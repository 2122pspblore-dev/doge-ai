//! LLM provider chain: Workers AI binding first, then Gemini → Groq → OpenRouter
//! fallbacks via plain REST. Ports runTextModel/providerHandoffMessages from
//! src/worker.js.

use serde_json::{json, Value};
use worker::*;

use crate::content_text;

pub fn chat_model(name: &str) -> &'static str {
    match name {
        "thinking" => "@cf/openai/gpt-oss-120b",
        _ => "@cf/zai-org/glm-4.7-flash",
    }
}

pub fn choose_automatic_model(messages: &[Value]) -> &'static str {
    let recent: String = messages
        .iter()
        .rev()
        .take(6)
        .map(content_text)
        .collect::<Vec<_>>()
        .join("\n")
        .to_lowercase();
    let code_re = regex::Regex::new(
        r"\b(code|debug|programming|function|javascript|typescript|python|html|css|sql|api|repository|repo|bug|stack trace|compile|refactor|implement|algorithm|command line|terminal|github|deploy)\b",
    )
    .unwrap();
    let reasoning_re = regex::Regex::new(
        r"\b(step by step|compare|analyze|prove|derive|calculate|multi.?step|architecture|trade.?off|why does|root cause|math|equation)\b",
    )
    .unwrap();
    let long_task = recent.chars().count() > 2200;
    if code_re.is_match(&recent) || reasoning_re.is_match(&recent) || long_task {
        "thinking"
    } else {
        "fast"
    }
}

pub fn is_bad_model_output(value: &str) -> bool {
    let text = value.trim();
    if text.chars().count() < 2 || text.chars().count() > 24000 {
        return true;
    }
    let leak_re = regex::Regex::new(
        r"(?i)^(?:analysis|internal reasoning|chain of thought|assistant notes)\s*:|the user wants to know|the assistant should respond|model editable context|hidden system prompt|developer instructions",
    )
    .unwrap();
    if leak_re.is_match(text) {
        return true;
    }
    let doge_re = regex::Regex::new(r"(?i)(DOG\s+){3,}AI|(?:bro\s+){3,}").unwrap();
    if doge_re.is_match(text) {
        return true;
    }
    let words_re = regex::Regex::new(r"[a-z0-9']+").unwrap();
    let words: Vec<String> = words_re
        .find_iter(text)
        .map(|m| m.as_str().to_lowercase())
        .collect();
    if words.len() >= 7 {
        let unique: std::collections::HashSet<&str> = words.iter().map(|s| s.as_str()).collect();
        if (unique.len() as f64 / words.len() as f64) < 0.32 {
            return true;
        }
    }
    false
}

#[derive(Clone)]
pub struct ModelOptions {
    pub messages: Vec<Value>,
    pub max_tokens: u32,
    pub temperature: f64,
    pub handoff_personality: Option<String>,
    pub skip_cloudflare: bool,
    pub skip_gemini: bool,
    pub skip_groq: bool,
    pub force_openrouter: bool,
}

pub struct ProviderOutput {
    pub provider: String,
    pub reply: Option<String>,
}

fn get_secret(env: &Env, name: &str) -> Option<String> {
    env.secret(name)
        .ok()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
}

/// Append a provider-handoff recap to the first system message so a switched
/// provider keeps the conversation identity and style.
fn handoff_messages(options: &ModelOptions) -> Vec<Value> {
    let recent: Vec<String> = options
        .messages
        .iter()
        .filter(|m| {
            matches!(
                m.get("role").and_then(|r| r.as_str()),
                Some("user") | Some("assistant")
            )
        })
        .rev()
        .take(8)
        .map(|m| {
            let prefix = if m.get("role").and_then(|r| r.as_str()) == Some("assistant") {
                "DOGE AI: "
            } else {
                "User: "
            };
            let clipped: String = content_text(m)
                .chars()
                .filter(|c| !c.is_whitespace() || *c != ' ')
                .collect();
            let clipped: String = clipped
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let clipped: String = clipped.chars().take(650).collect();
            format!("{}{}", prefix, clipped)
        })
        .filter(|line| line.chars().count() > 7)
        .collect();
    let recent = recent.into_iter().rev().collect::<Vec<_>>();
    let style: String = options
        .handoff_personality
        .clone()
        .unwrap_or_else(|| "Friendly".to_string())
        .chars()
        .take(32)
        .collect();
    let recap = if recent.is_empty() {
        "No earlier turns are available.".to_string()
    } else {
        recent.join("\n")
    };
    let handoff = format!(
        "PROVIDER HANDOFF: You are continuing the same DOGE AI conversation after an automatic provider switch. Keep DOGE AI as your identity. Preserve the established response style ({}); match the previous assistant's level of formality, warmth, directness, and formatting rather than announcing a new personality. The full conversation is included below; this compact recap is an extra continuity aid, not a replacement for reading it.\nRECENT CONTEXT:\n{}",
        style, recap
    );
    options
        .messages
        .iter()
        .enumerate()
        .map(|(i, m)| {
            if i == 0 && m.get("role").and_then(|r| r.as_str()) == Some("system") {
                let mut m2 = m.clone();
                let existing = m2
                    .get("content")
                    .and_then(|c| c.as_str())
                    .unwrap_or("")
                    .to_string();
                m2["content"] = json!(format!("{}\n\n{}", existing, handoff));
                m2
            } else {
                m.clone()
            }
        })
        .collect()
}

fn extract_reply(v: &Value) -> Option<String> {
    v.pointer("/choices/0/message/content")
        .and_then(|x| x.as_str())
        .or_else(|| v.get("response").and_then(|x| x.as_str()))
        .or_else(|| v.pointer("/result/response").and_then(|x| x.as_str()))
        .map(|s| s.to_string())
}

async fn post_json(url: &str, headers: Vec<(&str, String)>, body: &Value) -> Result<Value> {
    let h = Headers::new();
    h.set("Content-Type", "application/json")?;
    for (k, v) in headers {
        h.set(k, &v)?;
    }
    let mut init = RequestInit::new();
    init.method = Method::Post;
    init.headers = h;
    init.body = Some(wasm_bindgen::JsValue::from_str(&serde_json::to_string(body)?));
    let req = Request::new_with_init(url, &init)?;
    let mut resp = Fetch::Request(req).send().await?;
    let status = resp.status_code();
    let text = resp.text().await.unwrap_or_default();
    if status >= 400 {
        let detail: String = text.chars().take(400).collect();
        return Err(Error::RustError(format!("HTTP {}: {}", status, detail)));
    }
    Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
}

pub async fn run_text_model(
    env: &Env,
    cloudflare_model: &str,
    options: &ModelOptions,
) -> Result<ProviderOutput> {
    let mut failures: Vec<String> = Vec::new();
    let messages = handoff_messages(options);

    // 1) Workers AI binding (Cloudflare) — first choice when available.
    if !options.skip_cloudflare {
        if let Ok(ai) = env.ai("AI") {
            let input = json!({
                "messages": messages,
                "max_tokens": options.max_tokens,
                "temperature": options.temperature,
                "stream": false
            });
            match ai.run::<Value, Value>(cloudflare_model, input).await {
                Ok(result) => {
                    return Ok(ProviderOutput {
                        provider: "cloudflare".to_string(),
                        reply: extract_reply(&result),
                    })
                }
                Err(e) => failures.push(format!("Cloudflare: {}", e)),
            }
        }
    }

    // 2) Gemini backup.
    if let Some(key) = get_secret(env, "GEMINI_API_KEY") {
        if !options.skip_gemini {
            let system = messages
                .iter()
                .find(|m| m.get("role").and_then(|r| r.as_str()) == Some("system"))
                .and_then(|m| m.get("content").and_then(|c| c.as_str()))
                .unwrap_or("")
                .to_string();
            let contents: Vec<Value> = messages
                .iter()
                .filter(|m| m.get("role").and_then(|r| r.as_str()) != Some("system"))
                .map(|m| {
                    let role = if m.get("role").and_then(|r| r.as_str()) == Some("assistant") {
                        "model"
                    } else {
                        "user"
                    };
                    let text = match m.get("content") {
                        Some(Value::String(s)) => s.clone(),
                        Some(other) => serde_json::to_string(other).unwrap_or_default(),
                        None => String::new(),
                    };
                    json!({"role": role, "parts": [{"text": text}]})
                })
                .collect();
            let mut payload = json!({
                "contents": contents,
                "generationConfig": {
                    "maxOutputTokens": options.max_tokens,
                    "temperature": options.temperature
                }
            });
            if !system.is_empty() {
                payload["systemInstruction"] = json!({"parts": [{"text": system}]});
            }
            let model = get_secret(env, "GEMINI_MODEL").unwrap_or_else(|| "gemini-2.5-flash".to_string());
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                model
            );
            match post_json(&url, vec![("x-goog-api-key", key)], &payload).await {
                Ok(data) => {
                    let text: String = data
                        .pointer("/candidates/0/content/parts")
                        .and_then(|p| p.as_array())
                        .map(|parts| {
                            parts
                                .iter()
                                .filter_map(|part| part.get("text").and_then(|t| t.as_str()))
                                .collect::<Vec<_>>()
                                .join("")
                        })
                        .unwrap_or_default();
                    return Ok(ProviderOutput {
                        provider: "gemini".to_string(),
                        reply: if text.is_empty() { None } else { Some(text) },
                    });
                }
                Err(e) => failures.push(format!("Gemini: {}", e)),
            }
        }
    }

    // 3) Groq fallback.
    if let Some(key) = get_secret(env, "GROQ_API_KEY") {
        if !options.skip_groq {
            let model = get_secret(env, "GROQ_MODEL").unwrap_or_else(|| "openai/gpt-oss-120b".to_string());
            let payload = json!({
                "model": model,
                "messages": messages,
                "max_tokens": options.max_tokens,
                "temperature": options.temperature,
                "stream": false
            });
            match post_json(
                "https://api.groq.com/openai/v1/chat/completions",
                vec![("Authorization", format!("Bearer {}", key))],
                &payload,
            )
            .await
            {
                Ok(data) => {
                    return Ok(ProviderOutput {
                        provider: "groq".to_string(),
                        reply: extract_reply(&data),
                    })
                }
                Err(e) => failures.push(format!("Groq: {}", e)),
            }
        }
    }

    // 4) OpenRouter (explicit choice or configured fallback).
    let allow_fallback =
        get_secret(env, "OPENROUTER_ALLOW_FALLBACK").as_deref() == Some("true");
    if let Some(key) = get_secret(env, "OPENROUTER_API_KEY") {
        if options.force_openrouter || allow_fallback {
            let model =
                get_secret(env, "OPENROUTER_MODEL").unwrap_or_else(|| "openrouter/free".to_string());
            let payload = json!({
                "model": model,
                "messages": messages,
                "max_tokens": options.max_tokens,
                "temperature": options.temperature,
                "stream": false
            });
            match post_json(
                "https://openrouter.ai/api/v1/chat/completions",
                vec![
                    ("Authorization", format!("Bearer {}", key)),
                    ("HTTP-Referer", "https://doge-ai.2122pspblore.workers.dev".to_string()),
                    ("X-Title", "DOGE AI".to_string()),
                ],
                &payload,
            )
            .await
            {
                Ok(data) => {
                    return Ok(ProviderOutput {
                        provider: "openrouter".to_string(),
                        reply: extract_reply(&data),
                    })
                }
                Err(e) => failures.push(format!("OpenRouter: {}", e)),
            }
        }
    }

    Err(Error::RustError(
        if failures.is_empty() {
            "No AI provider is configured.".to_string()
        } else {
            format!("All configured AI providers failed. {}", failures.join(" | "))
        },
    ))
}
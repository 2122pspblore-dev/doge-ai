//! Live web search for current-information answers. Ports searchWeb and its
//! providers (Google News RSS, DuckDuckGo HTML, Bing HTML, CoinGecko,
//! Microsoft Service Health) from src/worker.js.

use serde_json::{json, Value};
use worker::*;

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for byte in s.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{:02X}", byte)),
        }
    }
    out
}

fn url_decode(s: &str) -> String {
    let mut out: Vec<u8> = Vec::new();
    let raw = s.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' && i + 2 < raw.len() {
            if let Ok(byte) = u8::from_str_radix(
                std::str::from_utf8(&raw[i + 1..i + 3]).unwrap_or("00"),
                16,
            ) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(if raw[i] == b'+' { b' ' } else { raw[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Strip markup/CDATA and decode the common HTML entities, collapsing whitespace.
pub fn decode_search_text(value: &str) -> String {
    let mut out = value.to_string();
    let cdata = regex::Regex::new(r"<!\[CDATA\[([\s\S]*?)\]\]>").unwrap();
    out = cdata.replace_all(&out, "$1").into_owned();
    let script = regex::Regex::new(r"(?is)<script\b[\s\S]*?</script>").unwrap();
    out = script.replace_all(&out, " ").into_owned();
    let style = regex::Regex::new(r"(?is)<style\b[\s\S]*?</style>").unwrap();
    out = style.replace_all(&out, " ").into_owned();
    let tags = regex::Regex::new(r"<[^>]*>").unwrap();
    out = tags.replace_all(&out, " ").into_owned();
    out = out.replace("&amp;", "&");
    out = out.replace("&quot;", "\"");
    let num_entity = regex::Regex::new(r"&#x27;|&#39;").unwrap();
    out = num_entity.replace_all(&out, "'").into_owned();
    out = out.replace("&lt;", "<");
    out = out.replace("&gt;", ">");
    let numeric = regex::Regex::new(r"&#(\d+);").unwrap();
    out = numeric
        .replace_all(&out, |caps: &regex::Captures| {
            caps[1]
                .parse::<u32>()
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string())
                .unwrap_or_default()
        })
        .into_owned();
    let hex_numeric = regex::Regex::new(r"(?i)&#x([0-9a-f]+);").unwrap();
    out = hex_numeric
        .replace_all(&out, |caps: &regex::Captures| {
            u32::from_str_radix(&caps[1], 16)
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string())
                .unwrap_or_default()
        })
        .into_owned();
    let ws = regex::Regex::new(r"\s+").unwrap();
    ws.replace_all(&out.trim(), " ").into_owned()
}

async fn fetch_text(url: &str, accept: &str) -> Result<String> {
    let headers = Headers::new();
    headers.set(
        "User-Agent",
        "Mozilla/5.0 (compatible; DOGEAI/1.0; +https://doge-ai.2122pspblore.workers.dev)",
    )?;
    headers.set("Accept", accept)?;
    let mut init = RequestInit::new();
    init.method = Method::Get;
    init.headers = headers;
    let req = Request::new_with_init(url, &init)?;
    let mut resp = Fetch::Request(req).send().await?;
    let status = resp.status_code();
    if status >= 400 {
        return Err(Error::RustError(format!("HTTP {}", status)));
    }
    resp.text().await.map_err(Error::from)
}

fn extract_tag(block: &str, tag: &str) -> String {
    let re = regex::Regex::new(&format!(r"(?is)<{}(?:\s[^>]*)?>([\s\S]*?)</{}>", tag, tag)).unwrap();
    re.captures(block)
        .map(|c| c[1].to_string())
        .unwrap_or_default()
}

async fn search_google_news(query: &str) -> Result<Vec<Value>> {
    let url = format!(
        "https://news.google.com/rss/search?q={}&hl=en-US&gl=US&ceid=US:en",
        url_encode(query)
    );
    let xml = fetch_text(&url, "application/rss+xml, application/xml, text/xml").await?;
    let item_re = regex::Regex::new(r"(?is)<item(?:\s[^>]*)?>[\s\S]*?</item>").unwrap();
    let mut results = Vec::new();
    for caps in item_re.captures_iter(&xml) {
        let block = caps.get(0).map(|m| m.as_str()).unwrap_or("");
        let title = decode_search_text(&extract_tag(block, "title"));
        let link = decode_search_text(&extract_tag(block, "link"));
        let snippet = decode_search_text(&extract_tag(block, "description"));
        let published = decode_search_text(&extract_tag(block, "pubDate"));
        if title.is_empty() || !(link.starts_with("http://") || link.starts_with("https://")) {
            continue;
        }
        let snippet_full = if published.is_empty() {
            snippet
        } else {
            format!("{}. {}", published, snippet)
        };
        results.push(json!({
            "title": title,
            "url": link,
            "snippet": snippet_full,
            "provider": "Google News RSS"
        }));
        if results.len() >= 6 {
            break;
        }
    }
    if results.is_empty() {
        return Err(Error::RustError("Google News RSS returned no parseable results".to_string()));
    }
    Ok(results)
}

async fn search_duckduckgo(query: &str) -> Result<Vec<Value>> {
    let url = format!(
        "https://html.duckduckgo.com/html/?q={}",
        url_encode(query)
    );
    let html = fetch_text(&url, "text/html,application/xhtml+xml").await?;
    let anchor_re = regex::Regex::new(
        r#"(?i)<a\b(?=[^>]*\bclass=["'][^"']*result__a)([^>]*)>([\s\S]*?)</a>"#,
    )
    .unwrap();
    let href_re = regex::Regex::new(r#"(?i)\bhref=["']([^"']+)["']"#).unwrap();
    let snippet_re = regex::Regex::new(
        r#"(?i)class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)</(?:a|div)>"#,
    )
    .unwrap();
    let mut results = Vec::new();
    for caps in anchor_re.captures_iter(&html) {
        let attrs = &caps[1];
        let inner = &caps[2];
        let href = href_re
            .captures(attrs)
            .map(|c| c[1].replace("&amp;", "&"))
            .unwrap_or_default();
        if href.is_empty() {
            continue;
        }
        // Unwrap DuckDuckGo redirect links (uddg param).
        let target = if href.contains("uddg=") {
            url_decode(
                href.split("uddg=")
                    .nth(1)
                    .and_then(|rest| rest.split('&').next())
                    .unwrap_or(""),
            )
        } else {
            href
        };
        if !(target.starts_with("http://") || target.starts_with("https://")) {
            continue;
        }
        let title = decode_search_text(inner);
        let snippet = decode_search_text(
            &snippet_re
                .captures(&html)
                .map(|c| c[1].to_string())
                .unwrap_or_default(),
        );
        if title.is_empty() {
            continue;
        }
        results.push(json!({
            "title": title,
            "url": target,
            "snippet": snippet,
            "provider": "DuckDuckGo"
        }));
        if results.len() >= 5 {
            break;
        }
    }
    if results.is_empty() {
        return Err(Error::RustError(
            "DuckDuckGo page returned but no parseable results".to_string(),
        ));
    }
    Ok(results)
}

async fn search_bing(query: &str) -> Result<Vec<Value>> {
    let url = format!("https://www.bing.com/search?q={}", url_encode(query));
    let html = fetch_text(&url, "text/html,application/xhtml+xml").await?;
    let block_re = regex::Regex::new(
        r#"(?i)<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>[\s\S]*?</li>"#,
    )
    .unwrap();
    let h2_re = regex::Regex::new(r"(?i)<h2\b[^>]*>([\s\S]*?)</h2>").unwrap();
    let a_re = regex::Regex::new(r#"(?i)<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)</a>"#).unwrap();
    let p_re = regex::Regex::new(r"(?i)<p\b[^>]*>([\s\S]*?)</p>").unwrap();
    let mut results = Vec::new();
    for caps in block_re.captures_iter(&html) {
        let block = caps.get(0).map(|m| m.as_str()).unwrap_or("");
        let heading = h2_re
            .captures(block)
            .map(|c| c[1].to_string())
            .unwrap_or_default();
        let (href, title) = match a_re.captures(&heading) {
            Some(c) => (c[1].to_string(), decode_search_text(&c[2])),
            None => (String::new(), String::new()),
        };
        if href.is_empty() || !(href.starts_with("http://") || href.starts_with("https://")) {
            continue;
        }
        let snippet = decode_search_text(
            &p_re
                .captures(block)
                .map(|c| c[1].to_string())
                .unwrap_or_default(),
        );
        if title.is_empty() {
            continue;
        }
        results.push(json!({
            "title": title,
            "url": href,
            "snippet": snippet,
            "provider": "Bing"
        }));
        if results.len() >= 5 {
            break;
        }
    }
    if results.is_empty() {
        return Err(Error::RustError("Bing page returned but no parseable results".to_string()));
    }
    Ok(results)
}

async fn search_bitcoin_price() -> Result<Vec<Value>> {
    let url = "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true";
    let text = fetch_text(url, "application/json").await?;
    let data: Value = serde_json::from_str(&text)
        .map_err(|e| Error::RustError(format!("CoinGecko returned invalid JSON: {}", e)))?;
    let price = data
        .pointer("/bitcoin/usd")
        .and_then(|p| p.as_f64())
        .filter(|p| p.is_finite())
        .ok_or_else(|| Error::RustError("CoinGecko returned no valid BTC/USD price".to_string()))?;
    let change = data.pointer("/bitcoin/usd_24h_change").and_then(|c| c.as_f64());
    let price_str = format_price(price);
    let change_str = match change {
        Some(c) if c.is_finite() => format!(
            "; 24-hour change: {}{:.2}%",
            if c >= 0.0 { "+" } else { "" },
            c
        ),
        _ => String::new(),
    };
    Ok(vec![json!({
        "title": "Bitcoin (BTC) live USD market price — CoinGecko",
        "url": "https://www.coingecko.com/en/coins/bitcoin",
        "snippet": format!("BTC/USD: ${}{} Retrieved {}.", price_str, change_str, crate::js_now_iso()),
        "provider": "CoinGecko API"
    })])
}

fn format_price(price: f64) -> String {
    let rounded = (price * 100.0).round() / 100.0;
    let whole = rounded as i64;
    let cents = ((rounded - whole as f64) * 100.0).round() as i64;
    let whole_str = {
        let s = whole.to_string();
        let mut out = String::new();
        let bytes: Vec<char> = s.chars().collect();
        let mut count = 0;
        for &c in bytes.iter().rev() {
            if count > 0 && count % 3 == 0 {
                out.insert(0, ',');
            }
            out.insert(0, c);
            count += 1;
        }
        out
    };
    format!("{}.{}", whole_str, format!("{:02}", cents.abs()))
}

async fn search_microsoft_status() -> Result<Vec<Value>> {
    let urls = [
        "https://status.cloud.microsoft/m365",
        "https://sdf.status.cloud.microsoft/",
    ];
    let label_re = regex::Regex::new(
        r"(?i)service interruption|serviceinterruption|service degradation|servicedegradation|extended recovery|extendedrecovery|restoring service|restoringservice|investigating|service restored|servicerestored|all products are operational|all products operational|operational|serviceoperational",
    )
    .unwrap();
    let mut labels: Vec<String> = Vec::new();
    let mut any_page = false;
    for url in urls {
        match fetch_text(url, "text/html,application/xhtml+xml").await {
            Ok(html) => {
                any_page = true;
                let visible = decode_search_text(&html);
                for m in label_re.find_iter(&visible) {
                    let label = m.as_str().to_string();
                    if !labels.contains(&label) {
                        labels.push(label);
                    }
                }
            }
            Err(_) => continue,
        }
    }
    if !any_page || labels.is_empty() {
        // Fail closed: never present unverified status as authoritative.
        return Ok(vec![json!({
            "title": "Microsoft 365 live status could not be verified",
            "url": "https://status.cloud.microsoft/m365",
            "snippet": "DOGE AI attempted Microsoft's official status pages but could not extract a verifiable live status. No outage or operational state can be confirmed from this search. Check the official Microsoft Service Health page directly.",
            "provider": "Microsoft Service Health (verification unavailable)",
            "statusUnavailable": true
        })]);
    }
    Ok(vec![json!({
        "title": "Microsoft official service health status",
        "url": urls[0],
        "snippet": format!("Microsoft Service Health labels detected: {}.", labels.join(", ")),
        "provider": "Microsoft Service Health"
    })])
}

pub fn needs_live_search(text: &str) -> bool {
    let live_re = regex::Regex::new(
        r"(?i)\b(latest|today|tonight|right now|currently|current|this week|this month|breaking|real.?time|live|status|outage|weather|forecast|price|stock|exchange rate|news|recent|202[5-9])\b",
    )
    .unwrap();
    let search_re =
        regex::Regex::new(r"(?i)\b(search|look up|browse|check online|verify online)\b").unwrap();
    live_re.is_match(text) || search_re.is_match(text)
}

pub async fn search_web(query: &str) -> Result<Vec<Value>> {
    let q: String = query.trim().chars().take(500).collect();
    let ms_re = regex::Regex::new(r"(?i)\b(microsoft|office\s*365|m365|ms)\b").unwrap();
    let status_re =
        regex::Regex::new(r"(?i)\b(status|down|outage|service|working|online)\b").unwrap();
    if ms_re.is_match(&q) && status_re.is_match(&q) {
        if let Ok(results) = search_microsoft_status().await {
            if !results.is_empty() {
                return Ok(results);
            }
        }
    }
    let btc_re = regex::Regex::new(r"(?i)\b(bitcoin|btc)\b").unwrap();
    let price_re =
        regex::Regex::new(r"(?i)\b(price|value|worth|cost|trading|quote)\b").unwrap();
    if btc_re.is_match(&q) && price_re.is_match(&q) {
        if let Ok(results) = search_bitcoin_price().await {
            return Ok(results);
        }
    }
    if let Ok(results) = search_google_news(&q).await {
        return Ok(results);
    }
    if let Ok(results) = search_duckduckgo(&q).await {
        return Ok(results);
    }
    if let Ok(results) = search_bing(&q).await {
        return Ok(results);
    }
    Err(Error::RustError("No search provider returned results".to_string()))
}
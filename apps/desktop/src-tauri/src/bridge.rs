use axum::{
    body::Body,
    extract::{Query, State},
    http::{header::*, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use reqwest::{Client, Url};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

struct Ticket {
    path: String,
    expires: Instant,
}
impl Ticket {
    fn valid(&self, now: Instant) -> bool {
        now < self.expires
    }
}

#[derive(Default)]
struct Session {
    binding: Option<(String, String, Client)>,
    tickets: HashMap<String, Ticket>,
}

#[derive(Clone)]
pub struct Bridge {
    host: String,
    session: Arc<Mutex<Session>>,
}

fn valid_path(path: &str) -> bool {
    if let Some(route) = path.strip_prefix("/api/v1/discover/asmrone/") {
        let delimiter = if route.starts_with("cover/") { "?sourceId=" } else { "&sourceId=" };
        let route = match route.split_once(delimiter) {
            Some((base, id)) if (1..=128).contains(&id.len()) && id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')) => base,
            Some(_) => return false,
            None => route,
        };
        let digits = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
        if let Some(id) = route.strip_prefix("cover/") {
            return digits(id);
        }
        let Some((id, hash)) = route
            .strip_prefix("stream?workId=")
            .and_then(|s| s.split_once("&hash="))
        else {
            return false;
        };
        // The server encodes slashes in opaque hashes with encodeURIComponent.
        let hash = hash.replace("%2F", "/");
        return digits(id)
            && (1..=128).contains(&hash.len())
            && !hash.starts_with('/')
            && !hash.contains("//")
            && hash
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'/'));
    }
    let id = path
        .strip_prefix("/api/v1/tracks/")
        .and_then(|p| {
            p.strip_suffix("/stream?delivery=proxy")
                .or_else(|| p.strip_suffix("/stream"))
        })
        .or_else(|| path.strip_prefix("/api/v1/works/")?.strip_suffix("/cover"));
    id.is_some_and(|s| {
        (1..=128).contains(&s.len())
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    })
}

// reqwest's optional system-proxy feature would introduce additional crates.
// Preserve its environment handling and read static Windows settings when unset.
#[cfg(windows)]
fn system_client(builder: reqwest::ClientBuilder) -> Result<reqwest::ClientBuilder, String> {
    use std::{os::windows::process::CommandExt, process::Command};
    if ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]
        .iter()
        .any(|key| std::env::var_os(key).is_some_and(|v| !v.is_empty()))
    {
        return Ok(builder);
    }
    let Some(root) = std::env::var_os("SystemRoot") else {
        return Ok(builder);
    };
    let reg = std::path::PathBuf::from(root).join(r"System32\reg.exe");
    let read = |name: &str| -> Option<String> {
        let output = Command::new(&reg)
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings", "/v", name])
            .output().ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8_lossy(&output.stdout).lines().find_map(|line| {
            let mut fields = line.split_whitespace();
            if fields.next()? != name {
                return None;
            }
            fields.next()?;
            Some(fields.collect::<Vec<_>>().join(" "))
        })
    };
    if read("ProxyEnable").as_deref() != Some("0x1") {
        return Ok(builder);
    }
    let Some(server) = read("ProxyServer").filter(|s| !s.trim().is_empty()) else {
        return Ok(builder);
    };
    let bypass = read("ProxyOverride").unwrap_or_default();
    static_proxy(builder, &server, &bypass)
}

#[cfg(not(windows))]
fn system_client(builder: reqwest::ClientBuilder) -> Result<reqwest::ClientBuilder, String> {
    Ok(builder)
}

#[cfg(any(windows, test))]
fn static_proxy(
    mut builder: reqwest::ClientBuilder,
    server: &str,
    bypass: &str,
) -> Result<reqwest::ClientBuilder, String> {
    let exceptions = bypass.split(';').map(|s| s.trim().trim_start_matches("*."))
        .collect::<Vec<_>>().join(",");
    let use_local = bypass.split(';').any(|s| s.trim().eq_ignore_ascii_case("<local>"));
    for entry in server.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        let (scheme, address) = entry.split_once('=').unwrap_or(("", entry));
        let scheme = scheme.to_ascii_lowercase();
        if !matches!(scheme.as_str(), "" | "http" | "https") {
            continue;
        }
        let address = if address.contains("://") {
            address.to_owned()
        } else {
            format!("http://{address}")
        };
        let proxy = Url::parse(&address).map_err(|_| "Invalid system proxy")?;
        if !matches!(proxy.scheme(), "http" | "https") || proxy.host().is_none() {
            return Err("Invalid system proxy".into());
        }
        let rule = reqwest::Proxy::custom(move |url| {
            let host = url.host_str()?;
            let local = use_local && !host.contains('.') && !host.contains(':');
            (!local && (scheme.is_empty() || url.scheme() == scheme)).then(|| proxy.clone())
        }).no_proxy(reqwest::NoProxy::from_string(&exceptions));
        builder = builder.proxy(rule);
    }
    Ok(builder)
}

#[test]
fn system_proxy_formats() {
    for server in ["localhost:7890", "http=localhost:8080;https=127.0.0.1:7890"] {
        assert!(static_proxy(Client::builder(), server, "*.lan;<local>").unwrap().build().is_ok());
    }
    assert!(static_proxy(Client::builder(), "http://[", "").is_err());
}

fn media_client(mode: Option<&str>, proxy: Option<&str>) -> Result<Client, String> {
    let builder = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10));
    match mode.unwrap_or("direct") {
        "direct" => builder.no_proxy(),
        "system" => system_client(builder)?,
        "custom" => {
            let url = Url::parse(proxy.unwrap_or_default()).map_err(|_| "Invalid proxy")?;
            if !matches!(url.scheme(), "http" | "https") || url.host().is_none()
                || url.path() != "/" || url.query().is_some() || url.fragment().is_some()
                || !url.username().is_empty() || url.password().is_some() {
                return Err("Invalid proxy".into());
            }
            builder.proxy(reqwest::Proxy::all(url).map_err(|_| "Invalid proxy")?)
        }
        _ => return Err("Invalid proxy mode".into()),
    }.build().map_err(|_| "Cannot initialize media client".into())
}

#[test]
fn proxy_modes() {
    for mode in [None, Some("direct"), Some("system")] {
        assert!(media_client(mode, None).is_ok());
    }
    for url in ["http://localhost:7890", "https://proxy.example"] {
        assert!(media_client(Some("custom"), Some(url)).is_ok());
    }
    for url in ["", "socks5://localhost", "http://x/?a", "https://user:pw@x"] {
        assert!(media_client(Some("custom"), Some(url)).is_err());
    }
    assert!(media_client(Some("other"), None).is_err());
}

impl Bridge {
    pub async fn start() -> Result<Self, Box<dyn std::error::Error>> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let bridge = Self {
            host: listener.local_addr()?.to_string(),
            session: Default::default(),
        };
        let router = Router::new()
            .route("/media", get(media).options(media))
            .with_state(bridge.clone());
        tauri::async_runtime::spawn(async move {
            if axum::serve(listener, router).await.is_err() {
                eprintln!("Local media bridge stopped");
            }
        });
        Ok(bridge)
    }

    pub fn configure(&self, server: String, token: String, mode: Option<String>, proxy: Option<String>) -> Result<(), String> {
        let url = Url::parse(&server).map_err(|_| "Invalid server")?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || token.is_empty()
            || !token.bytes().all(|c| c.is_ascii_graphic())
        {
            return Err("Invalid binding".into());
        }
        let client = media_client(mode.as_deref(), proxy.as_deref())?;
        *self.session.lock().unwrap() = Session {
            binding: Some((url.as_str().trim_end_matches('/').into(), token, client)),
            tickets: HashMap::new(),
        };
        Ok(())
    }
    pub fn server(&self) -> Option<String> {
        self.session
            .lock()
            .unwrap()
            .binding
            .as_ref()
            .map(|b| b.0.clone())
    }
    pub fn clear(&self) {
        *self.session.lock().unwrap() = Session::default();
    }

    pub fn issue(&self, path: String) -> Result<String, String> {
        if !valid_path(&path) {
            return Err("Invalid media path".into());
        }
        let mut session = self.session.lock().unwrap();
        if session.binding.is_none() {
            return Err("No session".into());
        }
        let now = Instant::now();
        session.tickets.retain(|_, t| t.valid(now));
        if session.tickets.len() >= 4096 {
            return Err("Too many tickets".into());
        }
        let key = Uuid::new_v4().simple().to_string();
        session.tickets.insert(
            key.clone(),
            Ticket {
                path,
                expires: now + Duration::from_secs(300),
            },
        );
        Ok(format!("http://{}/media?ticket={key}", self.host))
    }

    fn resolve(&self, key: &str) -> Option<(String, String, Client)> {
        let session = self.session.lock().unwrap();
        let ticket = session
            .tickets
            .get(key)
            .filter(|t| t.valid(Instant::now()))?;
        let (base, token, client) = session.binding.as_ref()?;
        Some((format!("{base}{}", ticket.path), token.clone(), client.clone()))
    }
}

#[derive(serde::Deserialize)]
struct Params {
    ticket: String,
}

async fn media(
    State(bridge): State<Bridge>,
    method: Method,
    headers: HeaderMap,
    Query(params): Query<Params>,
) -> Result<Response, StatusCode> {
    if headers.get(HOST).map(|h| h.as_bytes()) != Some(bridge.host.as_bytes()) {
        return Err(StatusCode::FORBIDDEN);
    }
    let origin = headers.get(ORIGIN);
    if let Some(value) = origin {
        if !(matches!(
            value.to_str().unwrap_or_default(),
            "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost"
        ) || (cfg!(debug_assertions) && value == "http://localhost:5173"))
        {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    let (url, token, client) = bridge
        .resolve(&params.ticket)
        .ok_or(StatusCode::FORBIDDEN)?;
    let mut response = if method == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else {
        let mut request = client.request(method, url).bearer_auth(token);
        for name in [RANGE, IF_RANGE] {
            if let Some(value) = headers.get(&name) {
                request = request.header(name, value.clone());
            }
        }
        let upstream = request.send().await.map_err(|_| StatusCode::BAD_GATEWAY)?;
        if upstream.status().is_redirection() {
            return Err(StatusCode::BAD_GATEWAY);
        }
        let mut builder = Response::builder().status(upstream.status());
        for name in [
            CONTENT_TYPE,
            CONTENT_LENGTH,
            CONTENT_RANGE,
            ACCEPT_RANGES,
            ETAG,
            LAST_MODIFIED,
        ] {
            if let Some(value) = upstream.headers().get(&name) {
                builder = builder.header(name, value);
            }
        }
        builder
            .body(Body::from_stream(upstream.bytes_stream()))
            .map_err(|_| StatusCode::BAD_GATEWAY)?
    };
    let h = response.headers_mut();
    h.insert(CACHE_CONTROL, "no-store".parse().unwrap());
    h.insert(VARY, "Origin".parse().unwrap());
    if let Some(value) = origin {
        h.insert(ACCESS_CONTROL_ALLOW_ORIGIN, value.clone());
        h.insert(
            ACCESS_CONTROL_ALLOW_METHODS,
            "GET, HEAD, OPTIONS".parse().unwrap(),
        );
        h.insert(
            ACCESS_CONTROL_ALLOW_HEADERS,
            "Range, If-Range".parse().unwrap(),
        );
        h.insert(
            ACCESS_CONTROL_EXPOSE_HEADERS,
            "ETag, Content-Range, Accept-Ranges, Content-Length"
                .parse()
                .unwrap(),
        );
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovery_media_only() {
        let valid = |route: &str| valid_path(&format!("/api/v1/discover/asmrone/{route}"));
        assert!(valid("cover/123"));
        assert!(valid("cover/123?sourceId=a-b"));
        assert!(valid("stream?workId=123&hash=a%2Fb&sourceId=a-b"));
        assert!(!valid("cover/123?sourceId=a&sourceId=b"));
        assert!(valid("stream?workId=123&hash=a_1-b%2Fc"));
        for bad in [
            "cover/",
            "cover/../1",
            "cover/1?x",
            "cover/1%2F2",
            "stream?workId=&hash=a",
            "stream?workId=x&hash=a",
            "stream?workId=1&hash=",
            "stream?workId=1&hash=../x",
            "stream?workId=1&hash=%2e%2e%2Fx",
            "stream?workId=1&hash=https://host",
            "stream?workId=1&hash=%2F%2Fhost",
            "stream?workId=1&hash=a&hash=b",
            "subtitle?workId=1&hash=a",
        ] {
            assert!(!valid(bad));
        }
        assert!(!valid(&format!("stream?workId=1&hash={}", "a".repeat(129))));
    }
    #[test]
    fn only_media_routes() {
        assert!(valid_path("/api/v1/tracks/a-1/stream?delivery=proxy"));
        assert!(valid_path("/api/v1/works/x/cover"));
        for bad in [
            "https://host/api/v1/works/x/cover",
            "/api/v1/tracks/../stream",
            "/api/v1/works/%2f/cover",
            "/api/v1/tracks/x/stream?delivery=auto",
            "/api/v1/works/x/../../auth/me",
            "/api/v1/works//cover",
        ] {
            assert!(!valid_path(bad));
        }
    }
    #[test]
    fn expiry_is_exclusive() {
        let now = Instant::now();
        let ticket = Ticket {
            path: String::new(),
            expires: now + Duration::from_secs(300),
        };
        assert!(ticket.valid(now));
        assert!(!ticket.valid(ticket.expires));
        assert!(!ticket.valid(ticket.expires + Duration::from_secs(1)));
    }
}

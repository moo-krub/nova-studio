use std::collections::HashMap;
use serde::{Deserialize, Serialize};
use url::Url;

pub const SHORT_DRAMA_FLOW_JS: &str = include_str!("short_drama_flow.js");

#[derive(Debug, Clone)]
pub struct PluginManifest {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub version: &'static str,
    pub host_patterns: &'static [&'static str],
    pub script: &'static str,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PluginSettings {
    pub enabled: bool,
    pub config: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginRuntimeState {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub host_patterns: Vec<String>,
    pub enabled: bool,
    pub config: serde_json::Value,
    pub active_on_current_tab: bool,
}

static BUILTIN_PLUGINS: &[PluginManifest] = &[PluginManifest {
    id: "short_drama_flow",
    name: "Short Drama Studio (Google Flow)",
    description: "สร้างคิวฉากละครสั้นจีนแนวตั้ง 9:16 พร้อมระบบรันอัตโนมัติและดาวน์โหลดบน flow.google.com",
    version: "1.0.0",
    host_patterns: &["flow.google.com"],
    script: SHORT_DRAMA_FLOW_JS,
}];

pub fn builtin_plugins() -> &'static [PluginManifest] {
    BUILTIN_PLUGINS
}

pub fn find_plugin(id: &str) -> Option<&'static PluginManifest> {
    BUILTIN_PLUGINS.iter().find(|p| p.id == id)
}

pub fn host_matches_patterns(raw_url: &str, patterns: &[&str]) -> bool {
    let Ok(parsed) = Url::parse(raw_url) else {
        return false;
    };
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host_lower = host.to_ascii_lowercase();
    if host_lower == "accounts.google.com" {
        return false;
    }
    patterns.iter().any(|pat| {
        let p = pat.trim().to_ascii_lowercase();
        if p.is_empty() {
            return false;
        }
        host_lower == p || host_lower.ends_with(&format!(".{}", p))
    })
}

pub fn build_runtime_states(
    plugins: &HashMap<String, PluginSettings>,
    active_url: &str,
) -> Vec<PluginRuntimeState> {
    BUILTIN_PLUGINS
        .iter()
        .map(|manifest| {
            let saved = plugins.get(manifest.id);
            let enabled = saved.is_some_and(|s| s.enabled);
            let config = saved
                .map(|s| s.config.clone())
                .filter(|v| !v.is_null())
                .unwrap_or_else(|| serde_json::json!({}));
            let active_on_current_tab = enabled && host_matches_patterns(active_url, manifest.host_patterns);
            PluginRuntimeState {
                id: manifest.id.to_string(),
                name: manifest.name.to_string(),
                description: manifest.description.to_string(),
                version: manifest.version.to_string(),
                host_patterns: manifest.host_patterns.iter().map(|s| (*s).to_string()).collect(),
                enabled,
                config,
                active_on_current_tab,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugins_disabled_by_default() {
        let map = HashMap::new();
        let states = build_runtime_states(&map, "https://flow.google.com/project/f2e8736a-1c7f-46b1-876f-2ea45eaedb45");
        assert_eq!(states.len(), 1);
        assert_eq!(states[0].id, "short_drama_flow");
        assert!(!states[0].enabled);
        assert!(!states[0].active_on_current_tab);
    }

    #[test]
    fn host_matching_is_strict_and_protects_accounts_google() {
        let pats = &["flow.google.com"];
        assert!(host_matches_patterns(
            "https://flow.google.com/project/f2e8736a-1c7f-46b1-876f-2ea45eaedb45",
            pats
        ));
        assert!(host_matches_patterns("https://sub.flow.google.com/abc", pats));
        assert!(!host_matches_patterns("https://accounts.google.com/signin", pats));
        assert!(!host_matches_patterns("https://evil-flow.google.com.attacker.tld/", pats));
        assert!(!host_matches_patterns("about:blank", pats));
        assert!(!host_matches_patterns("blob:https://flow.google.com/123", pats));
    }

    #[test]
    fn enabled_plugin_marks_active_on_matching_tab() {
        let mut map = HashMap::new();
        map.insert(
            "short_drama_flow".to_string(),
            PluginSettings {
                enabled: true,
                config: serde_json::json!({ "projectName": "SystemCEO" }),
            },
        );
        let states = build_runtime_states(&map, "https://flow.google.com/project/f2e8736a-1c7f-46b1-876f-2ea45eaedb45");
        assert!(states[0].enabled);
        assert!(states[0].active_on_current_tab);
        assert_eq!(states[0].config["projectName"], "SystemCEO");

        let other = build_runtime_states(&map, "https://www.google.com/");
        assert!(other[0].enabled);
        assert!(!other[0].active_on_current_tab);
    }
}

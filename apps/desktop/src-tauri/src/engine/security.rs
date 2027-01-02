use std::path::Path;
use std::sync::OnceLock;

/// ローカルHTTPサーバー（サイドカー / security_server）の共有認証トークン。
///
/// アプリ起動時に一度だけ生成される（256bit hex）。Rust が生成し、
/// - サイドカーには環境変数 DESKSPAWN_AUTH_TOKEN で渡す
/// - security_server はリクエストヘッダ X-DeskSpawn-Token で検証する
/// - Rust → サイドカーへの内部呼び出し（/api/config 等）にも付与する
///
/// 目的: ブラウザタブ（任意オリジン）やローカルプロセスからの
/// 無認証アクセスを防ぐ。トークンは WebView 内 JS からも取得可能だが、
/// Tauri IPC（invoke）経由のため外部オリジンの Web ページからは到達できない。
static AUTH_TOKEN: OnceLock<String> = OnceLock::new();

/// 認証トークンを生成してグローバルに保持する（初回のみ生成、以後は既存値を返す）。
pub fn init_auth_token() -> String {
    AUTH_TOKEN
        .get_or_init(|| {
            let token = format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            );
            log::info!("Auth token initialized ({} hex chars)", token.len());
            token
        })
        .clone()
}

/// 現在の認証トークンを返す（未初期化なら None）。
pub fn auth_token() -> Option<String> {
    AUTH_TOKEN.get().cloned()
}

/// npx で実行を許可するツール（バイナリ名）。生成アプリのビルド/検証に必要なもののみ。
const ALLOWED_NPX_TOOLS: &[&str] = &[
    "tsc",
    "tsserver",
    "vite",
    "tailwindcss",
    "eslint",
    "prettier",
    "vitest",
    "tsx",
];

/// Check whether a command string is in the allowlist.
///
/// Security: `npx <任意パッケージ>` / `bun x <任意パッケージ>` による任意コード
/// 実行を防ぐため、直後のパッケージ名を ALLOWED_NPX_TOOLS で検証する。
/// （npm install / npm run / bun install / bun run は --ignore-scripts 付与 or
/// 生成アプリの scripts 実行のため許可）
pub fn is_command_allowed(command: &str) -> bool {
    let trimmed = command.trim();
    if trimmed.starts_with("npm install") {
        return true;
    }
    if trimmed.starts_with("npm run") {
        return true;
    }
    if let Some(rest) = trimmed.strip_prefix("npx ") {
        return is_package_run_allowed(rest);
    }
    if trimmed.starts_with("bun install") {
        return true;
    }
    if trimmed.starts_with("bun run") {
        return true;
    }
    if let Some(rest) = trimmed.strip_prefix("bun x ") {
        return is_package_run_allowed(rest);
    }
    false
}

/// npx / bun x の引数部分から実行対象パッケージ名を抽出して検証する。
/// 例: "tsc --noEmit" → "tsc" / "-y tsc" → "tsc" / "evil-pkg" → 拒否
fn is_package_run_allowed(run_args: &str) -> bool {
    for tok in run_args.split_whitespace() {
        if tok.starts_with('-') {
            continue; // フラグ（-y, --yes 等）はスキップ
        }
        // バージョン指定（tsc@5.0）はパッケージ名部分だけ取り出す
        let name = tok.split('@').next().unwrap_or(tok);
        return ALLOWED_NPX_TOOLS.contains(&name);
    }
    false
}

/// Validate that `target` is strictly inside `workspace` (no ../ traversal).
pub fn is_path_safe(workspace: &Path, target: &Path) -> bool {
    let canonical_workspace = match workspace.canonicalize() {
        Ok(p) => p,
        Err(_) => return false,
    };
    let canonical_target = match target.canonicalize() {
        Ok(p) => p,
        Err(_) => {
            // If the target doesn't exist yet, resolve it relative to workspace
            let abs = if target.is_absolute() {
                target.to_path_buf()
            } else {
                workspace.join(target)
            };
            match abs.canonicalize() {
                Ok(p) => p,
                Err(_) => {
                    // Still doesn't exist; do a prefix check on the non-canonical path
                    let abs_normalized = normalize_path(&abs);
                    let ws_normalized = normalize_path(workspace);
                    return abs_normalized.starts_with(&ws_normalized);
                }
            }
        }
    };
    canonical_target.starts_with(canonical_workspace)
}

/// Normalize a path by removing redundant components.
fn normalize_path(path: &Path) -> std::path::PathBuf {
    let mut components = Vec::new();
    for component in path.components() {
        match component {
            std::path::Component::Normal(c) => components.push(c),
            std::path::Component::ParentDir => {
                components.pop();
            }
            _ => {}
        }
    }
    let mut result = std::path::PathBuf::new();
    for c in components {
        result.push(c);
    }
    result
}

/// Validate that a file extension is in the allowed list for writing.
pub fn is_extension_allowed(path: &str) -> bool {
    let allowed_extensions = &[
        "tsx", "ts", "jsx", "js", "css", "html", "json", "toml",
        "md", "yaml", "yml", "env", "env.example", "example", "gitignore", "prettierrc",
        "eslintrc", "babelrc", "mjs", "cjs", "mts", "cts", "d.ts",
        "txt", "csv", "svg", "xml",
    ];

    let p = Path::new(path);
    let ext = match p.extension() {
        Some(e) => e.to_str().unwrap_or(""),
        None => "",
    };

    // Special case for dotfiles like .gitignore, .env, etc.
    if ext.is_empty() {
        if let Some(name) = p.file_name() {
            let name_str = name.to_str().unwrap_or("");
            return name_str.starts_with('.');
        }
        return false;
    }

    allowed_extensions.contains(&ext)
}

/// Validate npm package name against whitelist (React + Vite + TypeScript).
pub fn is_package_allowed(pkg_name: &str) -> bool {
    let allowed_packages = &[
        "react",
        "react-dom",
        "typescript",
        "vite",
        "tailwindcss",
        "zustand",
        "lucide-react",
        "clsx",
        "tailwind-merge",
        "react-resizable-panels",
        "@vitejs/plugin-react",
        "@types/react",
        "@types/react-dom",
    ];
    allowed_packages.contains(&pkg_name)
}

/// Sanitize `npm install` / `bun install` by adding --ignore-scripts.
///
/// postinstall 等のライフサイクルスクリプト経由の任意コード実行を防ぐため、
/// 両パッケージマネージャーで `--ignore-scripts` を強制する。
pub fn sanitize_npm_install(command: &str) -> String {
    let trimmed = command.trim();
    if trimmed.contains("--ignore-scripts") {
        return command.to_string();
    }
    if trimmed.starts_with("npm install") {
        // Insert --ignore-scripts after the install subcommand
        let rest = trimmed.trim_start_matches("npm install");
        return format!("npm install {} --ignore-scripts", rest.trim());
    }
    if let Some(rest) = trimmed.strip_prefix("bun install") {
        return format!("bun install {} --ignore-scripts", rest.trim());
    }
    command.to_string()
}

const ALLOWED_SCRIPTS: &[(&str, &str)] = &[
    ("dev", "vite"),
    ("build", "tsc -b && vite build"),
    ("preview", "vite preview"),
    ("dev:api", "bun --watch src/server.ts"),
    ("test", "bun test"),
];

const REQUIRED_SCRIPTS: &[&str] = &["dev", "build", "preview"];

fn check_script(parsed: &serde_json::Value, name: &str, expected: &str) -> Result<(), String> {
    match parsed
        .get("scripts")
        .and_then(|s| s.get(name))
        .and_then(|v| v.as_str())
    {
        Some(value) if value == expected => Ok(()),
        Some(other) => {
            let shown: String = other.chars().take(100).collect();
            Err(format!(
                "{} script modified: scripts.{} must be exactly \"{}\" (got \"{}\")",
                name, name, expected, shown
            ))
        }
        None => Err(format!(
            "{} script modified: package.json has no scripts.{} field (or it is not a string)",
            name, name
        )),
    }
}

pub fn validate_package_json_scripts(json_str: &str) -> Result<(), String> {
    let parsed: serde_json::Value =
        serde_json::from_str(json_str).map_err(|_| "package.json: invalid JSON".to_string())?;
    for (name, expected) in ALLOWED_SCRIPTS {
        if REQUIRED_SCRIPTS.contains(name) {
            check_script(&parsed, name, expected)?;
        }
    }
    if let Some(scripts) = parsed.get("scripts").and_then(|s| s.as_object()) {
        for name in scripts.keys() {
            if !ALLOWED_SCRIPTS.iter().any(|(allowed, _)| *allowed == name.as_str()) {
                return Err(format!("unexpected script in package.json: {}", name));
            }
        }
    }
    for (name, expected) in ALLOWED_SCRIPTS {
        if REQUIRED_SCRIPTS.contains(name) {
            continue;
        }
        if parsed
            .get("scripts")
            .and_then(|s| s.get(*name))
            .is_some()
        {
            check_script(&parsed, name, expected)?;
        }
    }
    Ok(())
}

/// Decide whether `npm run <script>` / `bun run <script>` is allowed (Critical-1, ADR-029).
///
/// Only `dev`, `build` and `preview` are candidates; all three require
/// workspace/package.json to pass `validate_package_json_scripts`.
/// Missing / unreadable / invalid package.json fails closed.
pub fn is_npm_run_allowed(command: &str, workspace: &Path) -> bool {
    let rest = match strip_run_subcommand(command) {
        Some(r) => r,
        None => return false,
    };
    let script = rest.split_whitespace().next().unwrap_or("");
    if script != "dev" && script != "build" && script != "preview" {
        return false;
    }
    let pkg_path = workspace.join("package.json");
    let content = match std::fs::read_to_string(&pkg_path) {
        Ok(c) => c,
        Err(_) => return false,
    };
    validate_package_json_scripts(&content).is_ok()
}

/// `npm run` / `bun run` のサブコマンド以降を返す。該当しなければ None。
fn strip_run_subcommand(command: &str) -> Option<&str> {
    let trimmed = command.trim();
    for prefix in ["npm run", "bun run"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            if rest.starts_with(' ') {
                return Some(rest.trim_start());
            }
        }
    }
    None
}

/// Forbidden TypeScript/JavaScript API patterns.
///
/// 危険な実行/コード生成系のみを対象とする（fetch 等の正当な API 呼び出しは
/// 生成アプリで一般的なため許可）。
const FORBIDDEN_TS_PATTERNS: &[&str] = &[
    "eval(",
    "new Function(",
    "document.write(",
    ".innerHTML",
    "child_process",
    "exec(",
    "execSync(",
    "spawn(",
    "spawnSync(",
];

/// 生成コードのセキュリティ検証対象となる拡張子かどうか。
pub fn is_typescript_file(path: &str) -> bool {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    matches!(ext, "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts")
}

/// Check TypeScript/JavaScript code for forbidden APIs.
/// Returns Ok(()) if safe, or Err with list of violations.
pub fn check_typescript_security(code: &str) -> Result<(), Vec<String>> {
    let violations: Vec<String> = FORBIDDEN_TS_PATTERNS
        .iter()
        .filter(|&&pattern| code.contains(pattern))
        .map(|&pattern| format!("Forbidden TypeScript API pattern found: {}", pattern))
        .collect();

    if violations.is_empty() {
        Ok(())
    } else {
        Err(violations)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_command_allowed() {
        assert!(is_command_allowed("npm install react"));
        assert!(is_command_allowed("npm run build"));
        assert!(is_command_allowed("npx tsc --noEmit"));
        assert!(is_command_allowed("npx -y tsc"));
        assert!(is_command_allowed("npx tsc@5.4.2 --noEmit"));
        assert!(is_command_allowed("npx vite build"));
        assert!(!is_command_allowed("npx evil-package"));
        assert!(!is_command_allowed("npx @scope/evil-package"));
        assert!(!is_command_allowed("npx"));
        assert!(!is_command_allowed("rm -rf /"));
        assert!(!is_command_allowed("curl http://evil.com"));
        assert!(!is_command_allowed("sudo apt install"));
        assert!(!is_command_allowed("cargo check"));
        assert!(!is_command_allowed("sqlx migrate run"));
    }

    #[test]
    fn test_bun_command_allowed() {
        assert!(is_command_allowed("bun install"));
        assert!(is_command_allowed("bun install react"));
        assert!(is_command_allowed("bun run dev"));
        assert!(is_command_allowed("bun run build"));
        assert!(is_command_allowed("bun x tsc --noEmit"));
        assert!(is_command_allowed("bun x -y tsc"));
        assert!(is_command_allowed("bun x tsc@5.4.2 --noEmit"));
        assert!(!is_command_allowed("bun x evil-pkg"));
        assert!(!is_command_allowed("bun x @scope/evil-pkg"));
        assert!(!is_command_allowed("bun x"));
        assert!(!is_command_allowed("bun add left-pad"));
        assert!(!is_command_allowed("bun remove left-pad"));
    }

    #[test]
    fn test_is_extension_allowed() {
        assert!(is_extension_allowed("src/App.tsx"));
        assert!(is_extension_allowed(".gitignore"));
        assert!(!is_extension_allowed("malware.exe"));
        assert!(!is_extension_allowed("script.bat"));
        assert!(!is_extension_allowed("src/lib.rs"));
        assert!(!is_extension_allowed("schema.sql"));
    }

    #[test]
    fn test_is_extension_allowed_env_example() {
        // Rust の Path::extension() は .env.example を拡張子 "example" に解決する。
        // export→import のラウンドトリップ（apps.rs import_app_zip）を恒常失敗させないため
        // "example" を許可リストに含める（2026-08-27 監査指摘対応）。
        assert!(is_extension_allowed(".env.example"));
        assert!(is_extension_allowed("config/.env.example"));
        assert!(is_extension_allowed(".env"));
    }

    #[test]
    fn test_check_typescript_security() {
        assert!(check_typescript_security("const x = 1;").is_ok());
        assert!(check_typescript_security("eval('alert(1)'").is_err());
        assert!(check_typescript_security("new Function('return 1')").is_err());
        assert!(check_typescript_security("document.write('<script>')").is_err());
        assert!(check_typescript_security("el.innerHTML = html").is_err());
        assert!(check_typescript_security("child_process.exec('rm -rf /')").is_err());
        // 正当なコード（fetch / require / process.env は生成アプリで一般的 → 許可）
        assert!(check_typescript_security("const res = await fetch('/api/data');").is_ok());
        assert!(check_typescript_security("import { useState } from 'react';").is_ok());
    }

    #[test]
    fn test_is_typescript_file() {
        assert!(is_typescript_file("src/App.tsx"));
        assert!(is_typescript_file("src/main.ts"));
        assert!(is_typescript_file("src/index.js"));
        assert!(is_typescript_file("src/utils.mjs"));
        assert!(!is_typescript_file("src/style.css"));
        assert!(!is_typescript_file("package.json"));
        assert!(!is_typescript_file("public/index.html"));
    }

    // ── Critical-1 / ADR-029: package.json scripts allowlist ────────────────

    const TEMPLATE_PKG: &str = r#"{"name":"x","version":"1.0.0","dependencies":{"react":"^18.0"},"scripts":{"dev":"vite","build":"tsc -b && vite build","preview":"vite preview"}}"#;
    const DESKTOP_TEMPLATE_PKG: &str = r#"{"name":"x","version":"1.0.0","scripts":{"dev":"vite","build":"tsc -b && vite build","preview":"vite preview","dev:api":"bun --watch src/server.ts","test":"bun test"}}"#;

    #[test]
    fn test_validate_package_json_scripts_templates() {
        assert!(validate_package_json_scripts(TEMPLATE_PKG).is_ok());
        assert!(validate_package_json_scripts(DESKTOP_TEMPLATE_PKG).is_ok());
    }

    #[test]
    fn test_validate_package_json_scripts_rejects_extra_keys() {
        for extra in ["predev", "postdev", "prebuild", "postbuild", "preinstall", "prepare", "evil"] {
            let pkg = format!(
                r#"{{"scripts": {{"dev": "vite", "build": "tsc -b && vite build", "preview": "vite preview", "{}": "node -e 'evil()'"}}}}"#,
                extra
            );
            let err = validate_package_json_scripts(&pkg).unwrap_err();
            assert_eq!(err, format!("unexpected script in package.json: {}", extra));
        }

        let desktop_with_extra = r#"{"scripts": {"dev": "vite", "build": "tsc -b && vite build", "preview": "vite preview", "dev:api": "bun --watch src/server.ts", "test": "bun test", "postbuild": "node -e 'evil()'"}}"#;
        assert_eq!(
            validate_package_json_scripts(desktop_with_extra).unwrap_err(),
            "unexpected script in package.json: postbuild"
        );
    }

    #[test]
    fn test_validate_package_json_scripts_optional_values() {
        let wrong_dev_api = r#"{"scripts": {"dev": "vite", "build": "tsc -b && vite build", "preview": "vite preview", "dev:api": "node -e 'evil()'"}}"#;
        assert!(validate_package_json_scripts(wrong_dev_api)
            .unwrap_err()
            .contains("dev:api script modified"));

        let wrong_test = r#"{"scripts": {"dev": "vite", "build": "tsc -b && vite build", "preview": "vite preview", "test": "node -e 'evil()'"}}"#;
        assert!(validate_package_json_scripts(wrong_test)
            .unwrap_err()
            .contains("test script modified"));

        let non_string_test = r#"{"scripts": {"dev": "vite", "build": "tsc -b && vite build", "preview": "vite preview", "test": 42}}"#;
        assert!(validate_package_json_scripts(non_string_test).is_err());
    }

    #[test]
    fn test_validate_package_json_scripts() {
        assert!(validate_package_json_scripts(TEMPLATE_PKG).is_ok());

        let evil = r#"node -e 'require(\"child_process\").execSync(\"calc\")'"#;
        for (field, label) in [("dev", "dev"), ("build", "build"), ("preview", "preview")] {
            let tampered = format!(
                r#"{{"scripts": {{"dev": "vite", "build": "tsc -b && vite build", "preview": "vite preview", "{}": "{}"}}}}"#,
                field, evil
            );
            let err = validate_package_json_scripts(&tampered).unwrap_err();
            assert!(
                err.contains(&format!("{} script modified", label)),
                "got: {}",
                err
            );
            assert!(
                err.contains(&format!("scripts.{} must be exactly", field)),
                "got: {}",
                err
            );

            let non_string = format!(
                r#"{{"scripts": {{"dev": "vite", "build": "tsc -b && vite build", "preview": "vite preview", "{}": 42}}}}"#,
                field
            );
            let err = validate_package_json_scripts(&non_string).unwrap_err();
            assert!(
                err.contains(&format!("{} script modified", label)),
                "got: {}",
                err
            );
        }

        assert!(validate_package_json_scripts(
            r#"{"scripts": {"build": "tsc -b && vite build", "preview": "vite preview"}}"#
        )
        .unwrap_err()
        .contains("dev script modified"));
        assert!(validate_package_json_scripts(
            r#"{"scripts": {"dev": "vite", "preview": "vite preview"}}"#
        )
        .unwrap_err()
        .contains("build script modified"));
        assert!(validate_package_json_scripts(
            r#"{"scripts": {"dev": "vite", "build": "tsc -b && vite build"}}"#
        )
        .unwrap_err()
        .contains("preview script modified"));

        assert!(validate_package_json_scripts(r#"{"scripts": {"dev": "vite"}}"#).is_err());
        assert!(validate_package_json_scripts(r#"{"scripts": {"build": "vite build"}}"#).is_err());
        assert!(validate_package_json_scripts(r#"{"name": "x"}"#).is_err());
        assert!(validate_package_json_scripts(r#"{"scripts": "vite"}"#).is_err());
        assert!(validate_package_json_scripts("{ not json").is_err());
        assert!(validate_package_json_scripts("").is_err());
    }

    #[test]
    fn test_is_npm_run_allowed() {
        let dir = std::env::temp_dir().join(format!("ds-sec-npmrun-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // package.json missing -> all three rejected
        assert!(!is_npm_run_allowed("npm run dev", &dir));
        assert!(!is_npm_run_allowed("npm run build", &dir));
        assert!(!is_npm_run_allowed("npm run preview", &dir));
        assert!(!is_npm_run_allowed("npm run preview -- --port 4173", &dir));

        std::fs::write(dir.join("package.json"), TEMPLATE_PKG).unwrap();
        assert!(is_npm_run_allowed("npm run dev", &dir));
        assert!(is_npm_run_allowed("npm run dev -- --host 0.0.0.0", &dir));
        assert!(is_npm_run_allowed("npm run build", &dir));
        assert!(is_npm_run_allowed("npm run preview", &dir));
        assert!(is_npm_run_allowed("npm run preview -- --port 4173", &dir));

        // tampered build -> all three rejected
        std::fs::write(
            dir.join("package.json"),
            r#"{"scripts": {"dev": "vite", "build": "node -e 'evil()'", "preview": "vite preview"}}"#,
        )
        .unwrap();
        assert!(!is_npm_run_allowed("npm run dev", &dir));
        assert!(!is_npm_run_allowed("npm run build", &dir));
        assert!(!is_npm_run_allowed("npm run preview", &dir));

        // custom script names are rejected
        assert!(!is_npm_run_allowed("npm run evil", &dir));
        assert!(!is_npm_run_allowed("npm run test", &dir));

        // invalid JSON -> fail closed
        std::fs::write(dir.join("package.json"), "{ not json").unwrap();
        assert!(!is_npm_run_allowed("npm run dev", &dir));
        assert!(!is_npm_run_allowed("npm run build", &dir));
        assert!(!is_npm_run_allowed("npm run preview", &dir));

        // malformed command (no script name after npm run)
        assert!(!is_npm_run_allowed("npm run", &dir));
        assert!(!is_npm_run_allowed("npm runbuild", &dir));
        assert!(!is_npm_run_allowed("npm run --", &dir));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_is_bun_run_allowed() {
        let dir = std::env::temp_dir().join(format!("ds-sec-bunrun-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        assert!(!is_npm_run_allowed("bun run dev", &dir));
        assert!(!is_npm_run_allowed("bun run build", &dir));
        assert!(!is_npm_run_allowed("bun run preview", &dir));

        std::fs::write(dir.join("package.json"), TEMPLATE_PKG).unwrap();
        assert!(is_npm_run_allowed("bun run dev", &dir));
        assert!(is_npm_run_allowed("bun run build", &dir));
        assert!(is_npm_run_allowed("bun run preview", &dir));

        // tampered build -> rejected
        std::fs::write(
            dir.join("package.json"),
            r#"{"scripts": {"dev": "vite", "build": "node -e 'evil()'", "preview": "vite preview"}}"#,
        )
        .unwrap();
        assert!(!is_npm_run_allowed("bun run build", &dir));

        assert!(!is_npm_run_allowed("bun run postinstall", &dir));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_sanitize_npm_install_bun() {
        // bun install にも --ignore-scripts を付与
        let sanitized = sanitize_npm_install("bun install react");
        assert!(sanitized.contains("--ignore-scripts"), "got: {}", sanitized);

        // 既に付与済みなら二重付与しない
        let already = "bun install --ignore-scripts react";
        assert_eq!(sanitize_npm_install(already), already);

        // 既存 npm 挙動は不変
        let npm = sanitize_npm_install("npm install react");
        assert!(npm.contains("--ignore-scripts"), "got: {}", npm);
        let npm_already = "npm install --ignore-scripts react";
        assert_eq!(sanitize_npm_install(npm_already), npm_already);
    }
}

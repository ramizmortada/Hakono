fn read_product_name() -> String {
    let raw = std::fs::read_to_string("tauri.conf.json").unwrap_or_default();
    if let Some(idx) = raw.find("\"productName\"") {
        let rest = &raw[idx + "\"productName\"".len()..];
        if let Some(colon) = rest.find(':') {
            let after_colon = rest[colon + 1..].trim_start();
            if let Some(stripped) = after_colon.strip_prefix('"') {
                if let Some(end) = stripped.find('"') {
                    let name = &stripped[..end];
                    if !name.is_empty() {
                        return name.to_string();
                    }
                }
            }
        }
    }
    "Hakono".to_string()
}

fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rustc-env=APP_NAME={}", read_product_name());
    tauri_build::build()
}

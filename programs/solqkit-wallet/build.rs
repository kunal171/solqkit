use std::{env, fs, path::PathBuf};

const LOCAL_DEPLOYMENT: (&str, &str, &str) = (
    "HeDayQVgn2JVE6abC2JWBjMB2R82gUYG2iwBu3xHVr1m",
    "localhost",
    "http://localhost:4173",
);
const OUTCOMIA_DEPLOYMENT: (&str, &str, &str) = (
    "3p1e27Xgc3WBe8kFuTmRK3LbS7KHMo7PxXrkmeWzXxLG",
    "outcomia.xyz",
    "https://outcomia.xyz",
);

fn main() {
    let names = ["SOLQKIT_PROGRAM_ID", "SOLQKIT_RP_ID", "SOLQKIT_ORIGIN"];
    let [program, rp, origin] = names.map(|name| {
        println!("cargo:rerun-if-env-changed={name}");
        env::var_os(name).map(|value| {
            value
                .into_string()
                .expect("deployment values must be UTF-8")
        })
    });
    let (program, rp, origin) = match (program.as_deref(), rp.as_deref(), origin.as_deref()) {
        (Some(program), Some(rp), Some(origin)) => (program, rp, origin),
        (None, None, None) if env::var_os("CARGO_FEATURE_OUTCOMIA").is_some() => {
            OUTCOMIA_DEPLOYMENT
        }
        (None, None, None) => LOCAL_DEPLOYMENT,
        _ => panic!("set SOLQKIT_PROGRAM_ID, SOLQKIT_RP_ID and SOLQKIT_ORIGIN together"),
    };
    validate_origin(rp, origin);

    // Anchor needs the ID as a string literal to generate the deployment IDL.
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("deployment.rs");
    fs::write(
        output,
        format!(
            "anchor_lang::declare_id!({program:?});\n\
             pub const WEBAUTHN_RP_ID: &str = {rp:?};\n\
             pub const WEBAUTHN_ORIGIN: &str = {origin:?};\n"
        ),
    )
    .expect("write deployment constants");
}

/// The verifier compares the origin byte for byte with the browser assertion.
fn validate_origin(rp: &str, origin: &str) {
    let is_domain = |host: &str| {
        host.len() <= 253
            && host.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            })
    };
    let (scheme, authority) = origin
        .split_once("://")
        .expect("expected a WebAuthn origin");
    let host = match authority.split_once(':') {
        Some((host, port)) => {
            let number: u16 = port.parse().expect("expected a valid origin port");
            assert!(
                number > 0
                    && number.to_string() == port
                    && (scheme, number) != ("https", 443)
                    && (scheme, number) != ("http", 80),
                "omit the default port and use a canonical origin"
            );
            host
        }
        None => authority,
    };
    assert!(
        is_domain(rp)
            && is_domain(host)
            && (host == rp
                || host
                    .strip_suffix(rp)
                    .is_some_and(|prefix| prefix.ends_with('.')))
            && (scheme == "https"
                || (scheme == "http" && host == "localhost" && rp == "localhost")),
        "use a canonical HTTPS origin under the configured RP ID, or HTTP localhost"
    );
}

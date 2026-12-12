fn main() {
    println!("cargo:rerun-if-changed=../ui");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/player.m");
        cc::Build::new()
            .file("src/player.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("road_player");
        for framework in [
            "AppKit",
            "WebKit",
            "AVFoundation",
            "CoreMedia",
            "QuartzCore",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}

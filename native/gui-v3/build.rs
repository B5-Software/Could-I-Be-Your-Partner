// SPDX-License-Identifier: GPL-3.0-or-later
use std::{collections::BTreeSet, env, fs, path::PathBuf};

fn main() {
    let icons = PathBuf::from("../../node_modules/@tabler/icons");
    let mut src = String::from("pub fn asset(name:&str) -> &'static str {match name {\n");
    let names = concat!(
        "layout-sidebar layout-sidebar-right layout-dashboard plus search message-circle messages message-dots message-plus message-2 ",
        "settings sun moon chevron-down chevron-right chevron-up arrow-up arrow-down arrow-up-right arrow-left arrow-right arrow-back-up ",
        "copy paperclip cpu x minus square squares check spy history bulb code pencil list-check list circle-dashed circle ",
        "square-rounded-plus adjustments-horizontal adjustments device-desktop cloud stack-2 refresh reload rotate rotate-clockwise restore ",
        "file-text file-code file-import file-export file-plus file-description files folder folder-open folder-plus folder-symlink dots ",
        "square-rounded heart sitemap chart-line chart-bar bolt briefcase-2 database brain info-circle terminal download cloud-download upload ",
        "trash trash-x wand wallet shield-half shield shield-check shield-lock activity external-link ",
        "player-play player-stop player-pause player-skip-forward player-track-next device-gamepad-2 geometry edit bell microphone ",
        "world lock lock-open key key-off sparkles star circle-check circle-x circle-minus alert-circle alert-triangle plug book filter ",
        "robot keyboard camera camera-plus photo photo-plus git-branch git-commit git-compare brand-git puzzle palette home user scale ",
        "arrows-minimize arrows-maximize arrows-sort archive typography language mail server network dice stethoscope bug hash diamond cat ",
        "app-window receipt coins eye eye-off chevron-left bookmark clipboard compass device-floppy help inbox link login logout ",
        "maximize minimize pin pinned qrcode scan send table tag test-pipe volume zoom-in zoom-out zoom-reset"
    );
    let unique: BTreeSet<&str> = names.split_whitespace().collect();
    for name in unique {
        let path = icons.join(format!("icons/outline/{name}.svg"));
        println!("cargo:rerun-if-changed={}", path.display());
        let svg = fs::read_to_string(&path)
            .unwrap_or_else(|_| panic!("Missing @tabler/icons outline SVG: {name}"));
        src.push_str(&format!("{name:?} => {svg:?},\n"));
    }
    src.push_str("_=>unreachable!(\"unknown icon {name}\")}}");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("icons.rs"), src).unwrap();
    fs::copy(icons.join("LICENSE"), out.join("tabler-license.txt")).unwrap();
}

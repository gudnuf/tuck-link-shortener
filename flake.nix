{
  description = "Tuck: a link shortener on a Python Cloudflare Worker with local D1";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  # Nixpkgs 26.11 dropped Intel Macs; 26.05 still builds them.
  inputs.nixpkgs-intel-mac.url = "github:NixOS/nixpkgs/nixpkgs-26.05-darwin";

  outputs = { self, nixpkgs, nixpkgs-intel-mac }:
    let
      systems = [ "aarch64-darwin" "x86_64-darwin" "x86_64-linux" "aarch64-linux" ];
      pkgsFor = system:
        (if system == "x86_64-darwin" then nixpkgs-intel-mac else nixpkgs).legacyPackages.${system};
      forAll = f: nixpkgs.lib.genAttrs systems (system: f (pkgsFor system));
      # Host Python for uv. pywrangler picks the Worker's Python (3.14) from
      # the compatibility date and downloads the matching Pyodide build itself.
      tools = pkgs: [ pkgs.uv pkgs.nodejs_22 pkgs.python314 ];
      # The Phase 2 wallet (wallet/) and bot (bot/) are Rust; only the dev shell
      # needs them. The bot tests start nostr-rs-relay (strfry is Linux-only).
      rust = pkgs: [ pkgs.cargo pkgs.rustc pkgs.clippy pkgs.rustfmt pkgs.nostr-rs-relay ];
    in
    {
      apps = forAll (pkgs:
        let
          launch = pkgs.writeShellApplication {
            name = "tuck";
            runtimeInputs = tools pkgs ++ [ pkgs.bash pkgs.coreutils pkgs.curl ];
            text = ''
              # The store copy is read-only, but npm, uv and the build write
              # next to the sources. Copy once per source hash into the cache;
              # the rename is atomic, so a partial copy is never reused.
              src=${self}
              hash=$(basename "$src"); hash=''${hash%%-*}
              cache="''${XDG_CACHE_HOME:-$HOME/.cache}/tuck"
              dest="$cache/src-$hash"
              if [ ! -d "$dest" ]; then
                mkdir -p "$cache"
                tmp=$(mktemp -d "$cache/.tmp-XXXXXX")
                trap 'rm -rf "$tmp"' EXIT
                cp -R "$src/." "$tmp/"
                chmod -R u+rwX "$tmp"
                # rename(2) refuses a non-empty target, so a concurrent winner is kept.
                python3 -c 'import os, sys; os.rename(sys.argv[1], sys.argv[2])' "$tmp" "$dest" 2>/dev/null || true
                rm -rf "$tmp"
                trap - EXIT
              fi
              # Use the pinned interpreter, not one uv would otherwise download.
              export UV_PYTHON=${pkgs.python314}/bin/python3.14
              exec "$dest/scripts/bootstrap" "$@"
            '';
          };
        in
        { default = { type = "app"; program = "${launch}/bin/tuck"; }; });

      devShells = forAll (pkgs: { default = pkgs.mkShell { packages = tools pkgs ++ rust pkgs; }; });
    };
}

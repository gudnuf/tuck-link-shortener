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
      # Linux gets no nixpkgs Python: its loader cannot find the system
      # libstdc++ that PyPI wheels (pyjson5) link, and its setup hook exports
      # _PYTHON_SYSCONFIGDATA_NAME, which breaks the Pyodide interpreter.
      # uv's own pinned CPython build has neither problem.
      tools = pkgs: [ pkgs.uv pkgs.nodejs_22 ]
        ++ pkgs.lib.optional pkgs.stdenv.hostPlatform.isDarwin pkgs.python314;
      uvPython = pkgs: if pkgs.stdenv.hostPlatform.isDarwin then ''
        export UV_PYTHON=${pkgs.python314}/bin/python3.14
      '' else ''
        export UV_PYTHON=3.14 UV_PYTHON_PREFERENCE=only-managed
      '';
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
                # mv -T refuses a non-empty target, so a concurrent winner is kept.
                mv -T "$tmp" "$dest" 2>/dev/null || true
                rm -rf "$tmp"
                trap - EXIT
              fi
              ${uvPython pkgs}
              exec "$dest/scripts/bootstrap" "$@"
            '';
          };
          # uv's CPython and npm's workerd expect the standard Linux loader.
          # Give both the same private filesystem layout, including on NixOS.
          app = if pkgs.stdenv.hostPlatform.isLinux then pkgs.buildFHSEnv {
            name = "tuck";
            targetPkgs = p: [ p.zlib ];
            runScript = "${launch}/bin/tuck";
          } else launch;
        in
        { default = { type = "app"; program = "${app}/bin/tuck"; }; });

      devShells = forAll (pkgs: {
        default = pkgs.mkShell { packages = tools pkgs; shellHook = uvPython pkgs; };
      });
    };
}

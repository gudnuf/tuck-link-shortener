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
      tools = pkgs: [ pkgs.uv pkgs.nodejs_22 pkgs.python314 ]
        ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.patchelf pkgs.which ];
      runtime = pkgs: ''
        export UV_PYTHON=${pkgs.python314}/bin/python3.14
      '' + pkgs.lib.optionalString pkgs.stdenv.hostPlatform.isLinux ''
        # Pyodide queries its own sysconfig. Never pass the host module to it.
        unset _PYTHON_SYSCONFIGDATA_NAME
        # Workers also asks uv for python3.14 by name when building its venv.
        export UV_PYTHON_PREFERENCE=system
        # Native Python wheels (pyjson5) need libstdc++ even on a bare NixOS host.
        export LD_LIBRARY_PATH="${pkgs.lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib pkgs.zlib ]}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
        export TUCK_NIX_LOADER=${pkgs.stdenv.cc.bintools.dynamicLinker}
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
              ${runtime pkgs}
              exec "$dest/scripts/bootstrap" "$@"
            '';
          };
        in
        { default = { type = "app"; program = "${launch}/bin/tuck"; }; });

      devShells = forAll (pkgs: {
        default = pkgs.mkShell { packages = tools pkgs; shellHook = runtime pkgs; };
      });
    };
}

{
  description = "Stream bb server change notifications as NDJSON";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    flake-parts.url = "github:hercules-ci/flake-parts";
    treefmt-nix.url = "github:numtide/treefmt-nix";
  };

  outputs =
    inputs@{ self, flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      systems = [
        "x86_64-linux"
        "aarch64-darwin"
      ];

      imports = [ inputs.treefmt-nix.flakeModule ];

      perSystem =
        { pkgs, ... }:
        let
          nodejs = pkgs.nodejs_26;
          pnpm = pkgs.pnpm.override { nodejs-slim = pkgs.nodejs-slim_26; };

          vp = pkgs.writeShellApplication {
            name = "vp";
            runtimeInputs = [
              nodejs
              pnpm
            ];
            text = ''
              workspace_root="$PWD"
              while [[ "$workspace_root" != / && ! -f "$workspace_root/pnpm-workspace.yaml" ]]; do
                workspace_root="$(dirname "$workspace_root")"
              done

              if [[ ! -f "$workspace_root/pnpm-workspace.yaml" ]]; then
                printf '%s\n' "vp must run inside the ts-bb-events workspace" >&2
                exit 1
              fi

              if [[ "''${1:-}" == install ]]; then
                shift
                exec pnpm install "$@"
              fi

              vp_cli="$workspace_root/node_modules/vite-plus/bin/vp"
              if [[ ! -f "$vp_cli" ]]; then
                printf '%s\n' "The local Vite+ CLI is missing; run 'vp install' first" >&2
                exit 1
              fi

              export PATH="${nodejs}/bin:$workspace_root/node_modules/.bin:$PATH"
            ''
            + pkgs.lib.optionalString pkgs.stdenv.hostPlatform.isLinux ''
              tsrs_static="$workspace_root/node_modules/.pnpm/node_modules/@tsrs/linux-${
                if pkgs.stdenv.hostPlatform.isAarch64 then "arm64" else "x64"
              }-musl/tsrs"
              if [[ -z "''${TSRS_BINARY:-}" && -x "$tsrs_static" ]]; then
                export TSRS_BINARY="$tsrs_static"
              fi
            ''
            + ''
              exec ${nodejs}/bin/node "$vp_cli" "$@"
            '';
          };

          bb-events = pkgs.stdenv.mkDerivation (finalAttrs: {
            pname = "bb-events";
            version = (pkgs.lib.importJSON ./package.json).version;
            src = self;

            pnpmDeps = pkgs.fetchPnpmDeps {
              inherit (finalAttrs) pname version src;
              # The stock pnpm has a cached helper; the overridden one builds it from source.
              pnpm = pkgs.pnpm;
              fetcherVersion = 5;
              hash = "sha256-8X7gQmZess0GvEq4fraQm4+fKOnqIkOVycF2hHS2Z/A=";
            };

            nativeBuildInputs = [
              nodejs
              pnpm
              pkgs.pnpmConfigHook
              pkgs.makeWrapper
            ];

            buildPhase = ''
              runHook preBuild
              export PATH="${nodejs}/bin:$PWD/node_modules/.bin:$PATH"
              ${nodejs}/bin/node "$PWD/node_modules/vite-plus/bin/vp" pack
              runHook postBuild
            '';

            installPhase = ''
              runHook preInstall
              mkdir -p $out/lib/bb-events $out/bin
              cp dist/cli.mjs package.json README.md LICENSE $out/lib/bb-events/
              makeWrapper ${nodejs}/bin/node $out/bin/bb-events \
                --add-flags $out/lib/bb-events/cli.mjs
              runHook postInstall
            '';

            meta.mainProgram = "bb-events";
          });
        in
        {
          packages.default = bb-events;

          devShells.default = pkgs.mkShell {
            packages = [
              nodejs
              pnpm
              vp
            ];
          };

          treefmt.programs.nixfmt.enable = true;
        };
    };
}

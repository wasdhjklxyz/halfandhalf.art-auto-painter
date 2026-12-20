{
  description = "halfdraw: paint an image on halfandhalf.art";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAll (
        pkgs:
        let
          # node_modules needs network, so it is a fixed-output derivation.
          # After changing package.json / bun.lock, set nodeModulesHash to pkgs.lib.fakeHash and copy the real hash from the error.
          nodeModules = pkgs.stdenvNoCC.mkDerivation {
            name = "halfdraw-node-modules";
            src = pkgs.lib.fileset.toSource {
              root = ./.;
              fileset = pkgs.lib.fileset.unions [
                ./package.json
                ./bun.lock
              ];
            };
            nativeBuildInputs = [ pkgs.bun ];
            dontFixup = true;
            buildPhase = ''
              export HOME=$TMPDIR
              bun install --frozen-lockfile --ignore-scripts --no-progress
            '';
            installPhase = "cp -r node_modules $out";
            outputHashMode = "recursive";
            outputHashAlgo = "sha256";
            outputHash = "sha256-5VCLDGxNhFtZu6s64ff2b7z/HdO4Zg7AzyVYz8sE+Qk=";
          };
          app = pkgs.stdenvNoCC.mkDerivation {
            pname = "halfdraw";
            version = "0.1.0";
            src = pkgs.lib.fileset.toSource {
              root = ./.;
              fileset = pkgs.lib.fileset.unions [
                ./package.json
                ./src
              ];
            };
            nativeBuildInputs = [ pkgs.makeWrapper ];
            dontBuild = true;
            installPhase = ''
              mkdir -p $out/share/halfdraw $out/bin
              cp -r package.json src $out/share/halfdraw/
              ln -s ${nodeModules} $out/share/halfdraw/node_modules
              makeWrapper ${pkgs.bun}/bin/bun $out/bin/halfdraw --add-flags $out/share/halfdraw/src/cli.ts
            '';
            meta.mainProgram = "halfdraw";
          };
        in
        {
          default = app;
        }
      );

      apps = forAll (pkgs: {
        default = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.default}/bin/halfdraw";
        };
      });

      devShells = forAll (pkgs: {
        default = pkgs.mkShell {
          packages = [ pkgs.bun ];
          shellHook = ''
            [ -d node_modules ] || bun install
          '';
        };
      });
    };
}

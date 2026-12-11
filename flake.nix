{
  description = "Margin, Margin Docs, Margin Calendar and Margin Mail";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      fsl = {
        shortName = "FSL-1.1-MIT";
        fullName = "Functional Source License, Version 1.1, MIT Future License";
        url = "https://github.com/priyanshujain/margin/blob/main/apps/mail/LICENSE";
        free = false;
        redistributable = true;
      };

      darwinApps = pkgs: {
        margin = darwinApp pkgs {
          pname = "margin";
          tag = "margin";
          bundle = "Margin";
          pin = ./apps/margin/nix/darwin.json;
          license = fsl;
          description = "Notes kept in books, local first";
        };
        margin-docs = darwinApp pkgs {
          pname = "margin-docs";
          tag = "docs";
          bundle = "Margin Docs";
          pin = ./apps/docs/nix/darwin.json;
          license = pkgs.lib.licenses.mit;
          description = "A Markdown editor";
        };
        margin-calendar = darwinApp pkgs {
          pname = "margin-calendar";
          tag = "calendar";
          bundle = "Margin Calendar";
          pin = ./apps/calendar/nix/darwin.json;
          license = pkgs.lib.licenses.mit;
          description = "A calendar that works on its own, with Google, CalDAV and iCalendar feeds";
        };
        margin-mail = darwinApp pkgs {
          pname = "margin-mail";
          tag = "mail";
          bundle = "Margin Mail";
          pin = ./apps/mail/nix/darwin.json;
          license = fsl;
          description = "A calm, keyboard-first mail client";
        };
      };

      darwinApp = pkgs: pkgs.callPackage ./nix/darwin-app.nix { };

      linuxApps = pkgs: {
        margin-calendar = pkgs.callPackage ./apps/calendar/nix/package.nix { };
        margin-mail = pkgs.callPackage ./apps/mail/nix/package.nix { };
      };

      appsFor = pkgs: if pkgs.stdenv.hostPlatform.isDarwin then darwinApps pkgs else linuxApps pkgs;

      systems = [
        "x86_64-linux"
        "aarch64-darwin"
      ];
    in
    {
      packages = nixpkgs.lib.genAttrs systems (system: appsFor nixpkgs.legacyPackages.${system});

      overlays.default =
        final: prev:
        let
          apps = appsFor final;
        in
        nixpkgs.lib.genAttrs [
          "margin"
          "margin-docs"
          "margin-calendar"
          "margin-mail"
        ] (name: apps.${name});
    };
}

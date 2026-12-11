{
  lib,
  stdenvNoCC,
  fetchurl,
}:

{
  pname,
  tag,
  bundle,
  pin,
  description,
}:

let
  release = lib.importJSON pin;
  asset = lib.replaceStrings [ " " ] [ "." ] bundle;
in
stdenvNoCC.mkDerivation {
  inherit pname;
  inherit (release) version;

  src = fetchurl {
    url = "https://github.com/priyanshujain/margin/releases/download/${tag}-v${release.version}/${asset}_universal.app.tar.gz";
    inherit (release) hash;
  };

  sourceRoot = ".";

  # The bundle is notarized; any byte fixup touches would break its signature and its keychain access.
  dontFixup = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/Applications
    cp -R "${bundle}.app" $out/Applications/
    runHook postInstall
  '';

  meta = {
    inherit description;
    homepage = "https://github.com/priyanshujain/margin";
    license = lib.licenses.mit;
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = lib.platforms.darwin;
  };
}

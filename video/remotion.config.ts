import { Config } from "@remotion/cli/config";

// NixOS: use the Nix-built Chromium (see README in this folder) instead of a downloaded one.
if (process.env.CHROMIUM) Config.setBrowserExecutable(process.env.CHROMIUM);
Config.setVideoImageFormat("jpeg");
Config.setJpegQuality(95);
Config.setCodec("h264");
Config.setCrf(16);

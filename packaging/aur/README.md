# Aurora on Arch Linux (AUR)

`aurora-music-bin` repackages the `.deb` published on the
[Releases](https://github.com/prajithmalepati/Aurora/releases) page. Nothing is
compiled during the install.

This package is prepared in the repository but **not published to the AUR yet**;
publishing needs the maintainer's AUR account and SSH key. Once published:

```bash
git clone https://aur.archlinux.org/aurora-music-bin.git
cd aurora-music-bin
makepkg -si
```

Until then, build it from this directory:

```bash
cd packaging/aur/aurora-music-bin
makepkg -si
```

Runtime dependencies: `webkit2gtk-4.1`, `gstreamer`, `gst-plugins-base`,
`gst-plugins-good`. Optional: `gst-plugins-bad`, `gst-plugins-ugly` for more
codecs in the built-in web engine.

## Maintaining

- Bump `pkgver`, replace `sha256sums` (`makepkg -g`), and regenerate
  `.SRCINFO` with `makepkg --printsrcinfo > .SRCINFO`. Never hand-edit
  `.SRCINFO`.
- The `-bin` suffix is required by AUR rules for packages that repackage
  prebuilt binaries. The unsuffixed `aurora-git` name belongs to an unrelated
  package and must not be used.
- The v2.0.0 binary shipped without a license file; the project license is
  GPL-3.0-or-later.

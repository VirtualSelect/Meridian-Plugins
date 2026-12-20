"""Build the optional per-machine Windows service installer with WiX 3."""
from pathlib import Path
import argparse
import os
import shutil
import subprocess
import tempfile
import uuid
import xml.etree.ElementTree as xml

UPGRADE = "5E0A1451-7ABD-4E2F-87EF-6BB267CBFD73"


def guid(value):
    return str(uuid.uuid5(uuid.UUID(UPGRADE), value)).upper()


def build(directory, version):
    wix = xml.Element("Wix", xmlns="http://schemas.microsoft.com/wix/2006/wi")
    product = xml.SubElement(wix, "Product", Id=guid("MeridianRemote-" + version), UpgradeCode=UPGRADE,
                             Name="Meridian Remote Service", Language="1033",
                             Version=version, Manufacturer="Meridian")
    xml.SubElement(product, "Package", InstallerVersion="500", Compressed="yes",
                   InstallScope="perMachine", Platform="x64")
    xml.SubElement(product, "MajorUpgrade",
                   DowngradeErrorMessage="A newer remote component is already installed.")
    xml.SubElement(product, "MediaTemplate", EmbedCab="yes")
    icon = Path(__file__).resolve().parent / "assets" / "Meridian.ico"
    xml.SubElement(product, "Icon", Id=icon.name, SourceFile=str(icon))
    xml.SubElement(product, "Property", Id="ARPPRODUCTICON", Value=icon.name)
    root = xml.SubElement(product, "Directory", Id="TARGETDIR", Name="SourceDir")
    program_files = xml.SubElement(root, "Directory", Id="ProgramFiles64Folder")
    install = xml.SubElement(program_files, "Directory", Id="INSTALLFOLDER", Name="MeridianRemote")
    feature = xml.SubElement(product, "Feature", Id="Remote", Title="Remote Service", Level="1")
    folders = {directory: install}
    for index, path in enumerate(sorted(directory.rglob("*"))):
        if path.name == "MeridianService.msi":
            continue
        if path.is_symlink():
            raise ValueError(path)
        parent = folders[path.parent]
        if path.is_dir():
            folders[path] = xml.SubElement(parent, "Directory", Id=f"D{index}", Name=path.name)
            continue
        key = f"C{index}"
        component = xml.SubElement(parent, "Component", Id=key, Win64="yes",
                                   Guid=guid("MeridianRemote/" + path.relative_to(directory).as_posix()))
        xml.SubElement(component, "File", Id=f"F{index}", Source=str(path), KeyPath="yes")
        xml.SubElement(feature, "ComponentRef", Id=key)
        if path.name == "MeridianRemote.exe":
            xml.SubElement(component, "ServiceInstall", Id="InstallRemote", Name="MeridianRemote",
                           DisplayName="Meridian Remote Desktop", Type="ownProcess",
                           Start="auto", ErrorControl="normal", Arguments="--service", Vital="yes")
            xml.SubElement(component, "ServiceControl", Id="ControlRemote", Name="MeridianRemote",
                           Start="install", Stop="both", Remove="uninstall", Wait="yes")
    return xml.ElementTree(wix)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("--version", default="1.0.0")
    options = parser.parse_args()
    release = options.directory.resolve()
    if not (release / "MeridianRemote.exe").is_file():
        raise FileNotFoundError("MeridianRemote.exe")
    tools = Path(os.environ["WIX"]) / "bin"
    with tempfile.TemporaryDirectory() as tmp:
        build(release, options.version).write(Path(tmp, "remote.wxs"), encoding="utf-8", xml_declaration=True)
        subprocess.run([tools / "candle.exe", "-arch", "x64", "remote.wxs"], cwd=tmp, check=True)
        subprocess.run([tools / "light.exe", "remote.wixobj", "-out", "MeridianService.msi"], cwd=tmp, check=True)
        shutil.copyfile(Path(tmp, "MeridianService.msi"), release / "MeridianService.msi")

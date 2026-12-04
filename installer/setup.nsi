; recordingz-<version>-x64-setup.exe: the per-machine MSI inside an NSIS setup. Every app ships a .msi and a
; -setup.exe (decision of 2026-12-01). Here the setup runs the MSI it carries, so there is one installer logic
; (Package.wxs) and one entry in Settings -> Apps, and the updater (MSI) fits either way. The MSI asks for admin
; rights itself (UAC); the setup runs as the user, so the recordings folder is stored for that user.
;   recordingz-<version>-x64-setup.exe            the MSI's dialogs (recordings folder on a fresh install)
;   recordingz-<version>-x64-setup.exe /S         no questions (msiexec /passive: progress only)
; Built by build-setup.ps1: makensis -DVERSION=x.y.z -DMSI=<msi> -DOUT=<exe> -DICON=<ico> setup.nsi
Unicode true

!ifndef VERSION | MSI | OUT | ICON
  !error "pass -DVERSION, -DMSI, -DOUT and -DICON (build-setup.ps1 does)"
!endif

!include "FileFunc.nsh"
!include "LogicLib.nsh"

Name "recordingz ${VERSION}"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SilentInstall silent  ; no window of its own: the MSI shows its dialogs

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "recordingz"
VIAddVersionKey "CompanyName" "drzdez"
VIAddVersionKey "FileDescription" "recordingz setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "https://github.com/drzdez/recordingz"

Section
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "/oname=recordingz-${VERSION}-x64.msi" "${MSI}"
  StrCpy $1 ""
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/S" $2
  ${IfNot} ${Errors}
    StrCpy $1 " /passive"
  ${EndIf}
  ExecWait '"$SYSDIR\msiexec.exe" /i "$PLUGINSDIR\recordingz-${VERSION}-x64.msi"$1' $3
  SetOutPath "$TEMP"  ; let the plugins folder go
  SetErrorLevel $3    ; 0 done, 3010 done (restart), 1602 cancelled, else the MSI's error
SectionEnd

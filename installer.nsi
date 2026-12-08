; Lumina Windows installer (compiled with makensis; no Wine needed)
Unicode true
!include "MUI2.nsh"

!define APPNAME "Lumina"
!ifndef VERSION
  !define VERSION "0.4.4"
!endif
!ifndef SRC
  !define SRC "release/win-unpacked"
!endif
; Path separator for the File wildcard: makensis.exe on Windows needs -DSEP=\ (backslash).
!ifndef SEP
  !define SEP "/"
!endif
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}"

Name "${APPNAME}"
OutFile "release/Lumina-${VERSION}-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "Software\${APPNAME}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "${APPNAME} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "FileDescription" "${APPNAME} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "MIT"

!define MUI_ICON "build/icon.ico"
!define MUI_UNICON "build/icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\Lumina.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start Lumina"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; Closes a running copy so its files can be replaced, and the Aniyomi bridge's Java runtime, which runs from
; Lumina's own folder and keeps those files locked (that is what made silent updates fail before 0.7.2).
!macro CloseLumina
  nsExec::Exec 'taskkill /F /IM Lumina.exe'
  nsExec::Exec `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-Process java,javaw -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '$INSTDIR\*' } | Stop-Process -Force"`
  Sleep 1200
!macroend

Section "Install"
  !insertmacro CloseLumina
  SetOutPath "$INSTDIR"
  ; A file that is still being let go of: close everything again, wait, and retry a few times.
  StrCpy $0 0
  retry_rm:
    RMDir /r "$INSTDIR\resources"
    IfFileExists "$INSTDIR\resources\*.*" 0 rm_done
    IntOp $0 $0 + 1
    IntCmp $0 5 rm_done
    !insertmacro CloseLumina
    Sleep 1500
    Goto retry_rm
  rm_done:
  SetOverwrite on
  File /r "${SRC}${SEP}*"
  File "/oname=icon.ico" "build${SEP}icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall Lumina.exe"

  CreateShortCut "$SMPROGRAMS\${APPNAME}.lnk" "$INSTDIR\Lumina.exe" "" "$INSTDIR\icon.ico"
  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\Lumina.exe" "" "$INSTDIR\icon.ico"

  WriteRegStr HKCU "Software\${APPNAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${APPNAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall Lumina.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" 300000
SectionEnd

; After a silent update (started from inside Lumina), open Lumina again.
Function .onInstSuccess
  IfSilent 0 +2
    Exec '"$INSTDIR\Lumina.exe"'
FunctionEnd

; If it failed anyway, still open the copy that is there instead of leaving you with nothing.
Function .onInstFailed
  IfSilent 0 +3
    IfFileExists "$INSTDIR\Lumina.exe" 0 +2
      Exec '"$INSTDIR\Lumina.exe"'
FunctionEnd

Section "Uninstall"
  !insertmacro CloseLumina
  Delete "$SMPROGRAMS\${APPNAME}.lnk"
  Delete "$DESKTOP\${APPNAME}.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\${APPNAME}"
  ; Your library, settings and downloads in %APPDATA%\Lumina are kept.
SectionEnd

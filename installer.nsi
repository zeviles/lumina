; Lumina Windows installer (compiled with makensis; no Wine needed)
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"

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
; While installing.lock exists in here, starting Lumina says "Lumina is updating" instead of opening the old copy.
!define LOCKDIR "$TEMP\lumina-update"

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
!define MUI_CUSTOMFUNCTION_ABORT OnCancel
!define MUI_FINISHPAGE_RUN "$INSTDIR\Lumina.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start Lumina"

; An update started from inside Lumina (/UPDATE) shows only the progress page, titled "Updating Lumina", and
; closes itself when done. It is never fully silent, even when started with /S as Lumina 0.7.6 and older do:
; a silent update gave no sign that anything was happening, so Lumina got opened again mid-install, that old
; copy offered the update again and kept its files locked, and the install failed (the "update loop").
Var IsUpdate

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfUpdate
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfUpdate
!insertmacro MUI_PAGE_DIRECTORY
!define MUI_PAGE_CUSTOMFUNCTION_SHOW InstFilesShow
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfUpdate
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

FileErrorText "Lumina couldn't replace a file that is still in use:$\r$\n$0$\r$\n$\r$\nClose Lumina if it is open, then click Retry."

; Closes a running copy so its files can be replaced, and the Aniyomi bridge's Java runtime, which runs from
; Lumina's own folder and keeps those files locked. Waits (up to ~20 s) until they are really gone.
!macro CloseLumina
  nsExec::Exec 'taskkill /F /IM Lumina.exe'
  nsExec::Exec `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "for ($$i = 0; $$i -lt 40; $$i++) { $$left = @(Get-Process Lumina -ErrorAction SilentlyContinue) + @(Get-Process java,javaw -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '$INSTDIR\*' }); if ($$left.Count -eq 0) { break }; $$left | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 }"`
  Sleep 500
!macroend

Function .onInit
  StrCpy $IsUpdate 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  IfErrors not_update
    StrCpy $IsUpdate 1
    SetSilent normal
  not_update:
FunctionEnd

Function SkipIfUpdate
  StrCmp $IsUpdate 1 0 +2
    Abort
FunctionEnd

Function InstFilesShow
  StrCmp $IsUpdate 1 0 done
    !insertmacro MUI_HEADER_TEXT "Updating Lumina to ${VERSION}" "Lumina opens again by itself when this is done."
  done:
FunctionEnd

Section "Install"
  StrCmp $IsUpdate 1 0 +2
    SetAutoClose true
  CreateDirectory "${LOCKDIR}"
  FileOpen $1 "${LOCKDIR}\installing.lock" w
  FileWrite $1 "${VERSION}"
  FileClose $1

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
  ClearErrors
  File /r "${SRC}${SEP}*"
  File "/oname=icon.ico" "build${SEP}icon.ico"
  ; A file that couldn't be replaced (Ignore) leaves a half-updated copy: count the install as failed.
  IfErrors 0 files_ok
    Abort "Some of Lumina's files couldn't be replaced."
  files_ok:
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

; After an update started from inside Lumina, open Lumina again.
Function .onInstSuccess
  Delete "${LOCKDIR}\installing.lock"
  StrCmp $IsUpdate 1 run
  IfSilent run done
  run:
    Exec '"$INSTDIR\Lumina.exe"'
  done:
FunctionEnd

; If it failed anyway, still open the copy that is there (it says the update didn't finish) instead of leaving you with nothing.
Function .onInstFailed
  Delete "${LOCKDIR}\installing.lock"
  StrCmp $IsUpdate 1 run
  IfSilent run done
  run:
    IfFileExists "$INSTDIR\Lumina.exe" 0 done
      Exec '"$INSTDIR\Lumina.exe"'
  done:
FunctionEnd

Function OnCancel
  Delete "${LOCKDIR}\installing.lock"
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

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

; An update started from inside Lumina (/UPDATE /S) installs silently, with no window: Lumina closes and opens
; again on the new version a few seconds later. (0.7.6 and older were silent too and hit an "update loop" when
; Lumina was opened mid-install; Lumina now refuses to start while installing.lock is fresh, so that can't
; happen.) A locked-files problem still shows its message box, so a stuck install never fails unseen.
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

; Every step goes to install.log next to the downloaded update; Lumina shows the reason if an update fails.
!macro Log TEXT
  FileOpen $9 "${LOCKDIR}\install.log" a
  FileSeek $9 0 END
  FileWrite $9 "${TEXT}$\r$\n"
  FileClose $9
!macroend

; Closes everything that runs from Lumina's folder so its files can be replaced: Lumina itself, the Aniyomi
; bridge's Java runtime, and any other program started from there. Waits (up to ~30 s) until they are gone.
; The installer is 32-bit, and a 32-bit Get-Process can't see where 64-bit programs (like the bridge's Java)
; run from, so they were never closed and kept the files locked: that was why updates failed. Win32_Process
; reports every program's path, and the 64-bit PowerShell (Sysnative) is used where there is one.
; Never "taskkill /T": Lumina starts this installer, so killing Lumina's process tree killed the installer
; itself right after "Closing Lumina" (0.8.2 to 0.9.1), and updates only worked when Lumina happened to exit
; first. Lumina closes itself once it sees installing.lock, so wait for that (up to 8 s) before forcing it.
!macro CloseLumina
  StrCpy $8 "powershell"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 +2
    StrCpy $8 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::Exec `"$8" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "for ($$i = 0; $$i -lt 16; $$i++) { if (-not (Get-Process -Name Lumina -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 500 }"`
  nsExec::Exec 'taskkill /F /IM Lumina.exe'
  nsExec::Exec `"$8" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "for ($$i = 0; $$i -lt 60; $$i++) { $$left = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $$_.Name -eq 'Lumina.exe' -or ($$_.ExecutablePath -and $$_.ExecutablePath -like '$INSTDIR\*') }); if ($$left.Count -eq 0) { break }; $$left | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 500 }"`
  Sleep 800
!macroend

Function .onInit
  StrCpy $IsUpdate 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  IfErrors not_update
    StrCpy $IsUpdate 1
  not_update:
  ; Tell Lumina straight away that the installer is running (it waits for this before it closes).
  CreateDirectory "${LOCKDIR}"
  FileOpen $1 "${LOCKDIR}\installing.lock" w
  FileWrite $1 "${VERSION}"
  FileClose $1
  Delete "${LOCKDIR}\install.log"
  !insertmacro Log "Lumina ${VERSION} installer started ($R0)"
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
  !insertmacro Log "Closing Lumina"
  !insertmacro CloseLumina
  SetOutPath "$INSTDIR"
  ; A file that is still being let go of: close everything again, wait, and retry (about a minute in all).
  ; If it's still stuck, say so and let you retry, instead of quietly giving up.
  StrCpy $0 0
  retry_rm:
    RMDir /r "$INSTDIR\resources"
    IfFileExists "$INSTDIR\resources\*.*" 0 rm_done
    IntOp $0 $0 + 1
    !insertmacro Log "Old files still in use (try $0), closing programs again"
    IntCmp $0 12 rm_stuck rm_wait rm_stuck
    rm_stuck:
      !insertmacro Log "Files in $INSTDIR\resources are locked by another program"
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Lumina's old files are still in use by another program, so the update can't replace them.$\r$\n$\r$\nClose any program that might be using them (or restart your PC), then click Retry." IDRETRY rm_retry
      Abort "Lumina's old files were in use."
    rm_retry:
      StrCpy $0 0
    rm_wait:
    !insertmacro CloseLumina
    Sleep 3000
    Goto retry_rm
  rm_done:
  !insertmacro Log "Old files removed, copying the new version"
  SetOverwrite on
  ClearErrors
  File /r "${SRC}${SEP}*"
  File "/oname=icon.ico" "build${SEP}icon.ico"
  ; A file that couldn't be replaced (Ignore) leaves a half-updated copy: count the install as failed.
  IfErrors 0 files_ok
    !insertmacro Log "Copy failed: some files couldn't be written"
    Abort "Some of Lumina's files couldn't be replaced."
  files_ok:
  !insertmacro Log "Files copied"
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
  !insertmacro Log "Installed ${VERSION}"
  Delete "${LOCKDIR}\installing.lock"
  StrCmp $IsUpdate 1 run
  IfSilent run done
  run:
    Exec '"$INSTDIR\Lumina.exe"'
  done:
FunctionEnd

; If it failed anyway, still open the copy that is there (it says the update didn't finish) instead of leaving you with nothing.
Function .onInstFailed
  !insertmacro Log "FAILED"
  Delete "${LOCKDIR}\installing.lock"
  StrCmp $IsUpdate 1 run
  IfSilent run done
  run:
    IfFileExists "$INSTDIR\Lumina.exe" 0 done
      Exec '"$INSTDIR\Lumina.exe"'
  done:
FunctionEnd

Function OnCancel
  !insertmacro Log "Cancelled"
  Delete "${LOCKDIR}\installing.lock"
FunctionEnd

Section "Uninstall"
  !insertmacro CloseLumina
  Delete "$SMPROGRAMS\${APPNAME}.lnk"
  Delete "$DESKTOP\${APPNAME}.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\${APPNAME}"
  ; "Start with Windows".
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APPNAME}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APPNAME}"
  ; Your library, settings and downloads in %APPDATA%\Lumina are kept.
SectionEnd

Unicode true
RequestExecutionLevel user
Name "ML Experiment Manager"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\MLManager"
ShowInstDetails show
ShowUninstDetails show
SetCompressor zlib
Icon "${APP_ICON}"
UninstallIcon "${APP_ICON}"
VIProductVersion "${NUMERIC}"
VIAddVersionKey "ProductName" "ML Experiment Manager"
VIAddVersionKey "FileDescription" "ML Experiment Manager per-user setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "ML Experiment Manager contributors"
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\MLManager"
Page components
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Function .onInit
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\MLManager"
  SetShellVarContext current
FunctionEnd

Section "ML Experiment Manager" Main
  SectionIn RO
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${SOURCE}/*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\ML Experiment Manager.lnk" "$INSTDIR\MLManager.exe"
  WriteRegStr HKCU "${REGKEY}" "DisplayName" "ML Experiment Manager"
  WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${REGKEY}" "DisplayIcon" "$INSTDIR\MLManager.exe"
  WriteRegStr HKCU "${REGKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${REGKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${REGKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${REGKEY}" "EstimatedSize" ${KB}
SectionEnd
Section /o "Desktop shortcut"
  CreateShortcut "$DESKTOP\ML Experiment Manager.lnk" "$INSTDIR\MLManager.exe"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\ML Experiment Manager.lnk"
  Delete "$DESKTOP\ML Experiment Manager.lnk"
  !include "${REMOVE_FILES}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${REGKEY}"
SectionEnd

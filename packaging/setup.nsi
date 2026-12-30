Unicode true
RequestExecutionLevel user
Name "EpochAtlas"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\EpochAtlas"
ShowInstDetails show
ShowUninstDetails show
SetCompressor zlib
Icon "${APP_ICON}"
UninstallIcon "${APP_ICON}"
VIProductVersion "${NUMERIC}"
VIAddVersionKey "ProductName" "EpochAtlas"
VIAddVersionKey "FileDescription" "EpochAtlas per-user setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "EpochAtlas contributors"
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\EpochAtlas"
Page components
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Function .onInit
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\EpochAtlas"
  SetShellVarContext current
FunctionEnd

Section "EpochAtlas" Main
  SectionIn RO
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${SOURCE}/*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\EpochAtlas.lnk" "$INSTDIR\EpochAtlas.exe"
  WriteRegStr HKCU "${REGKEY}" "DisplayName" "EpochAtlas"
  WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${REGKEY}" "DisplayIcon" "$INSTDIR\EpochAtlas.exe"
  WriteRegStr HKCU "${REGKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${REGKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${REGKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${REGKEY}" "EstimatedSize" ${KB}
SectionEnd
Section /o "Desktop shortcut"
  CreateShortcut "$DESKTOP\EpochAtlas.lnk" "$INSTDIR\EpochAtlas.exe"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\EpochAtlas.lnk"
  Delete "$DESKTOP\EpochAtlas.lnk"
  !include "${REMOVE_FILES}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${REGKEY}"
SectionEnd

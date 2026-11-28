; Desinstalar de verdade (não a troca de versão do atualizador) tira o app da inicialização do Windows
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Transmitada"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Transmitada"
  ${endIf}
!macroend

; Desinstalar de verdade (não a troca de versão do atualizador) tira o app da inicialização do Windows.
; Só a entrada do Rustmit: a do Transmit ("Transmitada") é de outro app e fica.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Rustmit"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Rustmit"
  ${endIf}
!macroend

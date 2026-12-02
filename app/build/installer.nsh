; Desinstalar de verdade (não a troca de versão do atualizador) tira o app da inicialização do Windows
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Transmitada"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Transmitada"
  ${endIf}
!macroend

; 1.4: o app passou a se chamar "Transmit". O electron-builder costuma renomear o atalho antigo; se sobrar algum
; "Transmitada.lnk" (área de trabalho ou menu Iniciar), ele sai para não ficarem dois atalhos.
!macro customInstall
  Delete "$DESKTOP\Transmitada.lnk"
  Delete "$SMPROGRAMS\Transmitada.lnk"
!macroend

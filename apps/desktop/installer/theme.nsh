; All coordinates use 96-DPI logical pixels. Keep the native progress page in window-frame.cpp aligned.
!define INSTALLER_WINDOW_SIZE 600
!define INSTALLER_BRAND_Y 174
!define INSTALLER_BRAND_HEIGHT 196
!define INSTALLER_BUTTON_X 202
!define INSTALLER_BUTTON_Y 490
!define INSTALLER_BUTTON_WIDTH 196
!define INSTALLER_BUTTON_HEIGHT 44
!define INSTALLER_BUTTON_DIAMETER 36
!define INSTALLER_CONTROL_DIAMETER 20
!define INSTALLER_PROGRESS_X 110
!define INSTALLER_PROGRESS_Y 490
!define INSTALLER_PROGRESS_WIDTH 380
!define INSTALLER_PROGRESS_HEIGHT 4
!define INSTALLER_PROGRESS_DIAMETER 4
!define INSTALLER_STATUS_Y 512
!define INSTALLER_STATUS_HEIGHT 22
!define INSTALLER_MESSAGE_Y 372
!define INSTALLER_MESSAGE_HEIGHT 60
!define INSTALLER_FONT "Microsoft YaHei UI"
!define INSTALLER_BUTTON_FONT_SIZE 15
!define INSTALLER_STATUS_FONT_SIZE 14
; GDI+ ARGB values; GDI text uses COLORREF below.
!define INSTALLER_PRIMARY 0xFF181818
!define INSTALLER_PRIMARY_HOVER 0xFF373737
!define INSTALLER_PRIMARY_PRESSED 0xFF000000
!define INSTALLER_CONTROL_HOVER 0xFFEFEFEF
!define INSTALLER_CONTROL_PRESSED 0xFFDADADA
!define INSTALLER_DARK_CONTROL_HOVER 0xFF303030
!define INSTALLER_DARK_CONTROL_PRESSED 0xFF454545
!define INSTALLER_TRACK_COLOR 0xFFEAEAEA
!define INSTALLER_TEXT_COLORREF 0x181818

Var InstallerTheme
Var InstallerBgHex
Var InstallerTextHex
Var InstallerBgArgb
Var InstallerBgColorref
Var InstallerTextColorref
Var InstallerDisabledText
Var InstallerPrimary
Var InstallerPrimaryHover
Var InstallerPrimaryPressed
Var InstallerControlHover
Var InstallerControlPressed
Var InstallerTrack
Var InstallerButtonText
Var InstallerBorder

; SetCtlColors accepts only compile-time colors; choose between the two native palettes.
!macro InstallerControlColors HANDLE
    ${If} $InstallerTheme == "dark"
        SetCtlColors ${HANDLE} FFFFFF 151517
    ${Else}
        SetCtlColors ${HANDLE} 181818 FFFFFF
    ${EndIf}
!macroend

Function InstallerResolveTheme
    ${If} $InstallerTheme == "auto"
        ClearErrors
        ReadRegDWORD $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" "AppsUseLightTheme"
        ${If} ${Errors}
            StrCpy $0 1
        ${EndIf}
        ${If} $0 == 0
            StrCpy $InstallerTheme "dark"
        ${Else}
            StrCpy $InstallerTheme "light"
        ${EndIf}
    ${EndIf}
    ${If} $InstallerTheme == "dark"
        StrCpy $InstallerBgHex "151517"
        StrCpy $InstallerTextHex "FFFFFF"
        StrCpy $InstallerBgArgb 0xFF151517
        StrCpy $InstallerBgColorref 0x171515
        StrCpy $InstallerTextColorref 0xFFFFFF
        StrCpy $InstallerDisabledText 0xAAAAAA
        StrCpy $InstallerPrimary 0xFFF7F7F7
        StrCpy $InstallerPrimaryHover 0xFFEAEAEA
        StrCpy $InstallerPrimaryPressed 0xFFDADADA
        StrCpy $InstallerControlHover ${INSTALLER_DARK_CONTROL_HOVER}
        StrCpy $InstallerControlPressed ${INSTALLER_DARK_CONTROL_PRESSED}
        StrCpy $InstallerTrack 0xFF535353
        StrCpy $InstallerButtonText 0x181818
        StrCpy $InstallerBorder 0xFF535353
    ${Else}
        StrCpy $InstallerBgHex "FFFFFF"
        StrCpy $InstallerTextHex "181818"
        StrCpy $InstallerBgArgb 0xFFFFFFFF
        StrCpy $InstallerBgColorref 0xFFFFFF
        StrCpy $InstallerTextColorref ${INSTALLER_TEXT_COLORREF}
        StrCpy $InstallerDisabledText 0x707070
        StrCpy $InstallerPrimary ${INSTALLER_PRIMARY}
        StrCpy $InstallerPrimaryHover ${INSTALLER_PRIMARY_HOVER}
        StrCpy $InstallerPrimaryPressed ${INSTALLER_PRIMARY_PRESSED}
        StrCpy $InstallerControlHover ${INSTALLER_CONTROL_HOVER}
        StrCpy $InstallerControlPressed ${INSTALLER_CONTROL_PRESSED}
        StrCpy $InstallerTrack ${INSTALLER_TRACK_COLOR}
        StrCpy $InstallerButtonText 0xFFFFFF
        StrCpy $InstallerBorder 0xFFCFCFCF
    ${EndIf}
FunctionEnd

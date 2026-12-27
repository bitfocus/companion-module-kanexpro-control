# companion-module-kanexpro-control

Bitfocus Companion module for KanexPro products, version 1.4.11. See [companion/HELP.md](companion/HELP.md).

Controls KanexPro boxes from Companion: routing, sources, layouts, mute, volume and presets, with buttons that light up
for what the box shows now.

## Set up a connection

1. **Model**: the box's model (on its label).
2. **IP address**: the box's own IP address. An RS-232 box: the IP address of the KanexPro control expander
   (CR-EXPAND1 / CR-EXPAND4) whose serial port is wired to it, and in **TCP port** that serial port's TCP port.
3. **TCP port**: leave 0 for the model's own control port.
4. **Box number**: only for a box driven through its AV-over-IP controller (its number in the controller's list).

A box controlled on its own address (EXT-USB2IP, EXT-AVIP4K-KVM): only its own IP address. It is reached on its web port (80),
one request at a time; TCP port and Box number are not used. A setting the box takes only with others (the EXT-AVIP4K-KVM's
stream, picture and start-up picture) is sent with the values last read, so nothing is sent until the box has been read once.

A Dante bridge in standby answers nothing but its power state: its buttons go dark and a press changes nothing until
**Power On** is pressed. **Power Standby** puts it back. Up, Down and Toggle ask the bridge for that one level or mute first; if it
does not answer, nothing is sent.

Setting up a connection only reads the box. Nothing is sent to it until a button is pressed.

## Buttons

Open **Presets** and drag buttons onto a page: one per source for each output, a toggle for each on/off setting, up and
down for each level, and one for each saved preset on the box. A button lights up when the box says it is in that state.
**Variables** hold what the box reports (the source each output shows, levels, firmware).

## What's new in 1.4.11

5 more KanexPro products:

- Dante audio bridges: AUD-DTE-2X2XLR, AUD-DTE-4X4LINE, AUD-DTE-4X4XLR, AUD-DTE-8X8LINE, AUD-DTE-16X16XLR

- AVO-IP265-STREAM: Take the text off is gone: the box's control port does not accept it. Text on the picture is set, and taken off, on the box's own web page (System). The Closed system mode reading is gone too. Delete any button that used either. Every other setting and reading works as before.
- AVO-IPCTL-265 and its decoders: Nothing is in the source list. It shows when a decoder has no source of its own (none is routed to it, or it is part of a video wall), and choosing it takes the source away. Buttons you already have are unchanged.
- MMX-4X4CAT-70M, MMX-8X8CAT-70M, MMX-8X8AUD, MMX-16X16AUD: routes and power are read as often as before, the other settings about once a minute, so the matrix answers buttons faster.
- SW-4X2PS-70M: power and mute are read as often as before, the other settings about once a minute, so a button does not wait behind the readings.
- SW-5X1PS-70M: power, mute and the source on show are read as often as before, the other settings about once a minute, so a button does not wait behind the readings.
- AUD-DTE-2CHAMP, AUD-DTE-WPBTRCA, SW-4X2PS-70M and SW-5X1PS-70M: Up and Down on one output's or input's volume now start from the level the box is at. Before, the first press of Up could drop the level to almost nothing. If the box does not answer, nothing is sent.

## Models

- AUD-DTE-16X16XLR
- AUD-DTE-2CHAMP
- AUD-DTE-2X2XLR
- AUD-DTE-30AMP
- AUD-DTE-4X4LINE
- AUD-DTE-4X4XLR
- AUD-DTE-70AMP
- AUD-DTE-8X8LINE
- AUD-DTE-CTLBOX
- AUD-DTE-WPBT
- AUD-DTE-WPBTRCA
- AVO-IP265-4K
- AVO-IP265-STREAM
- AVO-IP265HD-DEC
- AVO-IP265HD-ENC
- AVO-IP265HDK-DEC
- AVO-IP265HDK-ENC
- AVO-IPCTL-265
- AVO-IPCTL-265HD
- AVO-IPCTL-JP2K
- AVO-IPCTL-SDV
- AVO-IPJP2K-DEC
- AVO-IPJP2K-ENC
- AVO-IPJP2KD-DEC
- AVO-IPJP2KD-ENC
- AVO-IPJP2KS-ENC
- AVO-IPJP2KUC-ENC
- AVO-IPJP2KWPM
- AVO-IPSDV-4K
- AVO-IPSDV-DEC
- AVO-IPSDV-ENC
- AVO-SDVLITE-DEC
- AVO-SDVLITE-ENC
- COL-HUD-21
- COL-HUD-21D
- COL-HUD-42
- CR-3XCONTROL
- CR-EXPAND1
- CR-EXPAND4
- CR-HOST6S
- CR-HOST8R
- CR-KEY10R
- CR-KEY8U
- CR-TOUCH4A
- CR-TOUCH6R
- EXT-AVIP4K-KVM
- EXT-HDBTUSBC-100M
- EXT-USB2IP
- EXT-USBC2XI-100M
- EXT-USBCPD2X4K-100M
- FLEX-MF16X20
- FLEX-MF24X36
- FLEX-MF24X60
- FLEX-MF8X10
- HDMX42A-18G
- HDMX44A-18G
- KVM-2X1DUAL8K
- KVM-2X1HDMI8K
- KVM-4X1MV4K
- MMX-16X16AUD
- MMX-4X4CAT-70M
- MMX-4X4VWMV
- MMX-8X8AUD
- MMX-8X8CAT-70M
- SP-1X4HD150M
- SP-1X8HD150M
- SP-HDMI2X4-8K
- SP-HDPOC1X4
- SP-HDPOC1X8
- SW-4X2PS-70M
- SW-5X1PS-70M
- VW-HDUSBC1X4
- VW-MVIEW4X1

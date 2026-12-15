# companion-module-kanexpro-control

Bitfocus Companion module for KanexPro products, version 1.2.0. See [companion/HELP.md](companion/HELP.md).

Controls KanexPro boxes from Companion: routing, sources, layouts, mute, volume and presets, with buttons that light up
for what the box shows now.

## Set up a connection

1. **Model**: the box's model (on its label).
2. **IP address**: the box's own IP address. An RS-232 box: the IP address of the KanexPro control expander
   (CR-EXPAND1 / CR-EXPAND4) whose serial port is wired to it, and in **TCP port** that serial port's TCP port.
3. **TCP port**: leave 0 for the model's own control port.
4. **Box number**: only for a box driven through its AV-over-IP controller (its number in the controller's list).

Setting up a connection only reads the box. Nothing is sent to it until a button is pressed.

## Buttons

Open **Presets** and drag buttons onto a page: one per source for each output, a toggle for each on/off setting, up and
down for each level, and one for each saved preset on the box. A button lights up when the box says it is in that state.
**Variables** hold what the box reports (the source each output shows, levels, firmware).

## Models

- AUD-DTE-2CHAMP
- AUD-DTE-30AMP
- AUD-DTE-WPBT
- AVO-IP265HDK-DEC
- AVO-IP265HDK-ENC
- AVO-IPCTL-265HD
- AVO-IPCTL-JP2K
- AVO-IPCTL-SDV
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
- EXT-HDBTUSBC-100M
- EXT-USBC2XI-100M
- EXT-USBCPD2X4K-100M
- FLEX-MF16X20
- FLEX-MF24X36
- FLEX-MF24X60
- FLEX-MF8X10
- HDMX42A-18G
- HDMX44A-18G
- MMX-16X16AUD
- MMX-4X4CAT-70M
- MMX-4X4VWMV
- MMX-8X8AUD
- MMX-8X8CAT-70M
- SP-1X8HD150M
- SP-HDPOC1X4
- SW-4X2PS-70M
- SW-5X1PS-70M
- VW-MVIEW4X1

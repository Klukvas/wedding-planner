/** The QR code of "find your table", as SVG markup for the table cards. */
import QRCode from 'qrcode';

export const qrSvg = (url: string, color: string): Promise<string> =>
  QRCode.toString(url, {
    type: 'svg',
    margin: 0,
    errorCorrectionLevel: 'M',
    color: { dark: color, light: '#0000' },
  });

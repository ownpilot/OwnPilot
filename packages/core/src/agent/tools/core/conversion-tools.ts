/**
 * Conversion Tool Definitions
 *
 * Tool schemas for currency, encoding, and color conversion.
 */

import type { ToolDefinition } from '../../types.js';

export const CONVERSION_TOOL_DEFS: readonly ToolDefinition[] = [
  // ===== CONVERSION TOOLS =====
  {
    name: 'convert_currency',
    description: 'Convert between currencies (uses approximate rates)',
    parameters: {
      type: 'object',
      properties: {
        amount: {
          type: 'number',
          description: 'Amount to convert',
        },
        from: {
          type: 'string',
          description: 'Source currency code (e.g., "USD", "EUR", "TRY")',
        },
        to: {
          type: 'string',
          description: 'Target currency code',
        },
      },
      required: ['amount', 'from', 'to'],
    },
  },
  // ===== ENCODING TOOLS =====
  {
    name: 'base64_encode',
    description: 'Encode text to Base64',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Text to encode',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'base64_decode',
    description: 'Decode Base64 to text',
    parameters: {
      type: 'object',
      properties: {
        encoded: {
          type: 'string',
          description: 'Base64 encoded string to decode',
        },
      },
      required: ['encoded'],
    },
  },
  {
    name: 'url_encode',
    description: 'URL encode/decode text',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Text to encode or decode',
        },
        decode: {
          type: 'boolean',
          description: 'If true, decode instead of encode (default: false)',
        },
      },
      required: ['text'],
    },
  },
  // ===== COLOR TOOLS =====
  {
    name: 'convert_color',
    description: 'Convert between color formats (HEX, RGB, HSL)',
    parameters: {
      type: 'object',
      properties: {
        color: {
          type: 'string',
          description: 'Color value (e.g., "#ff5733", "rgb(255,87,51)", "hsl(11,100%,60%)")',
        },
        to: {
          type: 'string',
          description: 'Target format: hex, rgb, hsl (default: all)',
        },
      },
      required: ['color'],
    },
  },
];

// ===========================================================================
// Executors
// ===========================================================================

/**
 * Conversion tool executors
 *
 * Executors: convert_currency, base64_encode, base64_decode, url_encode, convert_color
 */

import type { ToolExecutor } from '../../types.js';

export const CONVERSION_EXECUTORS: Record<string, ToolExecutor> = {
  convert_currency: async (args) => {
    const amount = args.amount as number;
    const from = (args.from as string).toUpperCase();
    const to = (args.to as string).toUpperCase();

    // Approximate exchange rates (USD base)
    const rates: Record<string, number> = {
      USD: 1,
      EUR: 0.92,
      GBP: 0.79,
      JPY: 149.5,
      CNY: 7.24,
      TRY: 32.5,
      AUD: 1.53,
      CAD: 1.36,
      CHF: 0.88,
      INR: 83.12,
      KRW: 1320,
      BRL: 4.97,
      MXN: 17.15,
      RUB: 89.5,
      SEK: 10.42,
      NOK: 10.58,
      DKK: 6.87,
      PLN: 3.98,
      THB: 35.2,
      SGD: 1.34,
      HKD: 7.82,
      NZD: 1.64,
      ZAR: 18.65,
      AED: 3.67,
      SAR: 3.75,
    };

    if (!rates[from] || !rates[to]) {
      return {
        content: `Error: Unknown currency code. Supported: ${Object.keys(rates).join(', ')}`,
        isError: true,
      };
    }

    const inUsd = amount / rates[from];
    const result = inUsd * rates[to];

    return {
      content: `${amount.toLocaleString()} ${from} = ${result.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${to}`,
    };
  },

  base64_encode: async (args) => {
    const text = args.text as string;
    return { content: Buffer.from(text, 'utf-8').toString('base64') };
  },

  base64_decode: async (args) => {
    const encoded = args.encoded as string;
    try {
      return { content: Buffer.from(encoded, 'base64').toString('utf-8') };
    } catch {
      return { content: 'Error: Invalid Base64 string', isError: true };
    }
  },

  url_encode: async (args) => {
    const text = args.text as string;
    const decode = args.decode as boolean;

    try {
      if (decode) {
        return { content: decodeURIComponent(text) };
      }
      return { content: encodeURIComponent(text) };
    } catch {
      return { content: 'Error: Invalid URL encoding', isError: true };
    }
  },

  convert_color: async (args) => {
    const color = (args.color as string).trim();
    const to = args.to as string | undefined;

    let r: number, g: number, b: number;

    // Parse HEX
    const hexMatch = color.match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i);
    if (hexMatch && hexMatch[1]) {
      let hex = hexMatch[1];
      if (hex.length === 3) {
        hex = hex
          .split('')
          .map((c) => c + c)
          .join('');
      }
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    }
    // Parse RGB
    else if (color.match(/^rgb/i)) {
      const rgbMatch = color.match(/rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
      if (rgbMatch && rgbMatch[1] && rgbMatch[2] && rgbMatch[3]) {
        r = parseInt(rgbMatch[1]);
        g = parseInt(rgbMatch[2]);
        b = parseInt(rgbMatch[3]);
      } else {
        return { content: 'Error: Invalid RGB format', isError: true };
      }
    }
    // Parse HSL
    else if (color.match(/^hsl/i)) {
      const hslMatch = color.match(/hsl\s*\(\s*(\d+)\s*,\s*(\d+)%?\s*,\s*(\d+)%?\s*\)/i);
      if (hslMatch && hslMatch[1] && hslMatch[2] && hslMatch[3]) {
        const h = parseInt(hslMatch[1]) / 360;
        const s = parseInt(hslMatch[2]) / 100;
        const l = parseInt(hslMatch[3]) / 100;

        if (s === 0) {
          r = g = b = Math.round(l * 255);
        } else {
          const hue2rgb = (p: number, q: number, t: number) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (q - p) * 6 * t;
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
            return p;
          };
          const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
          const p = 2 * l - q;
          r = Math.round(hue2rgb(p, q, h + 1 / 3) * 255);
          g = Math.round(hue2rgb(p, q, h) * 255);
          b = Math.round(hue2rgb(p, q, h - 1 / 3) * 255);
        }
      } else {
        return { content: 'Error: Invalid HSL format', isError: true };
      }
    } else {
      return { content: 'Error: Unrecognized color format', isError: true };
    }

    // Convert to all formats
    const hex = '#' + [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('');
    const rgb = `rgb(${r}, ${g}, ${b})`;

    const max = Math.max(r, g, b) / 255;
    const min = Math.min(r, g, b) / 255;
    const l = (max + min) / 2;
    let h = 0,
      s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      const rr = r / 255,
        gg = g / 255,
        bb = b / 255;
      if (rr === max) h = (gg - bb) / d + (gg < bb ? 6 : 0);
      else if (gg === max) h = (bb - rr) / d + 2;
      else h = (rr - gg) / d + 4;
      h /= 6;
    }
    const hsl = `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;

    if (to === 'hex') return { content: hex };
    if (to === 'rgb') return { content: rgb };
    if (to === 'hsl') return { content: hsl };

    return {
      content: `\u{1F3A8} Color Conversion:
HEX: ${hex}
RGB: ${rgb}
HSL: ${hsl}`,
    };
  },
};

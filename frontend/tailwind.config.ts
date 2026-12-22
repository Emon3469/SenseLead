import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        navy: {
          DEFAULT: '#0B2A4A',
          light: '#123A63',
          dark: '#081E35',
        },
        brand: {
          DEFAULT: '#0E86EA',
          hover: '#0A72CC',
          soft: '#E6F2FC',
          tint: '#F0F7FF',
          border: '#99C9F5',
        },
        surface: {
          canvas: '#FFFFFF',
          column: '#F4F6F9',
          subtle: '#F8FAFC',
          border: '#E5EAF0',
          hover: '#F1F5F9',
        },
      },
      fontFamily: {
        sans: ['var(--font-jakarta)', 'system-ui', '-apple-system', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 3px rgba(15, 23, 42, 0.05)',
        'card-hover': '0 4px 12px rgba(11, 42, 74, 0.08)',
        modal: '0 20px 50px rgba(11, 42, 74, 0.22)',
      },
      borderRadius: {
        lg: '10px',
        md: '8px',
        sm: '6px',
      },
    },
  },
  plugins: [],
};

export default config;

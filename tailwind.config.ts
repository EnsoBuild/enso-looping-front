import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        accent: '#1BD596',
        bg: '#0a0a0b',
        card: '#1c1d20',
        border: '#2a2b2f',
      },
    },
  },
  plugins: [],
};
export default config;

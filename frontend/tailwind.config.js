/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        primary: {
          50: '#ecfdf5',
          100: '#d1fae5',
          500: '#10b981',
          600: '#059669',
          900: '#064e3b',
        },
        accent: {
          blue: '#3b82f6',
          teal: '#14b8a6',
          red: '#ef4444'
        },
        // Accellor design system tokens, scoped to the `dcu-` prefix so they
        // can only ever be reached from Oil & Gas/DCU markup - Pharma pages
        // never reference these classes, so this addition can't affect them.
        dcu: {
          steel: {
            50: '#f0f8fa', 100: '#dceff3', 200: '#c9e6f2', 300: '#A1D4E9', 400: '#72B5C6',
            500: '#4d93a4', 600: '#327180', 700: '#285a66', 800: '#1c3a42', 900: '#0f2328', 950: '#012124',
          },
          slate: {
            50: '#f5f7f8', 100: '#e9edee', 200: '#cfd8dc', 300: '#b8c2ce', 400: '#8fa8b0',
            500: '#6c7b80', 600: '#44545A', 700: '#313e42', 800: '#1c2b2f', 900: '#0B2025', 950: '#012124',
          },
          red: {
            50: '#fff6f5', 100: '#ffeae8', 200: '#ffd4d0', 300: '#ffb2ad', 400: '#ff8a85',
            500: '#ff5357', 600: '#e23438', 700: '#b91c1c', 800: '#7f1414', 900: '#5c0f0f',
          },
          amber: {
            50: '#fff7ec', 100: '#ffecd4', 200: '#ffd9a6', 300: '#fcbb5d', 400: '#f2a93d',
            500: '#d98c1f', 600: '#b8720f', 700: '#8a560c', 800: '#5c3908', 900: '#3a2405',
          },
        },
      },
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
        dcuDisplay: ['"Cabinet Grotesk"', 'Inter', 'sans-serif'],
      },
      fontSize: {
        // Consolidates the ~84 hand-picked text-[Npx] arbitrary values found
        // across the app (text-[11.25px], text-[12.38px], text-[10.13px],
        // text-[11px], text-[10px]) into one rem-based token - those were
        // raw px, pre-multiplied by the html{font-size:112.5%} scale below,
        // which both defeats that scale rule and is exactly the kind of
        // fixed-px text a browser's "minimum font size" setting overrides
        // disproportionately relative to everything else on the page.
        '2xs': '0.625rem',
      },
      borderRadius: {
        'dcu-card': '14px',
      },
    },
  },
  plugins: [],
}

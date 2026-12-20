/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        tennis: { 50:'#f0fdf4',100:'#dcfce7',200:'#bbf7d0',300:'#86efac',400:'#4ade80',500:'#22c55e',600:'#16a34a',700:'#15803d',800:'#166534',900:'#14532d' },
        court: '#2d5016',
        // 2027 디자인 (제주시테니스앱과 같은 값) — 코트 녹색 + 테니스공 라임
        ink: '#0e3b2c', ink2: '#17523d', accent: '#17633f', ball: '#d6e84a',
        page: '#f2f5f1', body: '#11241c', sub: '#55665d', faint: '#8a978f',
        line: '#dfe6e0', soft: '#f4f7f3', soft2: '#e6efe9',
        live: '#d23b2a', liveSoft: '#fdecea', wait: '#b96a10', waitSoft: '#fdf1df',
      },
    },
  },
  plugins: [],
}

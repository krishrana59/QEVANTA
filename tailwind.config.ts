import type { Config } from "tailwindcss";
export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: { extend: { colors: { ink: "#20251f", accent: "#f9d85a" } } },
  plugins: [],
} satisfies Config;

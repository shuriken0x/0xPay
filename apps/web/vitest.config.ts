import react from "@vitejs/plugin-react"
import { mergeConfig } from "vitest/config"
import shared from "../../vitest.shared.ts"

export default mergeConfig(shared, {
  plugins: [react()],
  test: {
    environment: "jsdom",
  },
})

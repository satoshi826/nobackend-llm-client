/** The build values that point the app at the mock server at origin (README "Try it without real APIs"): the providers the e2e flows use */
export const mockEnv = (origin: string) => ({
  VITE_VENICE_BASE_URL: `${origin}/api/v1`,
  VITE_ANTHROPIC_BASE_URL: `${origin}/anthropic/v1`,
  VITE_OPENAI_BASE_URL: `${origin}/openai/v1`,
  VITE_TAVILY_BASE_URL: `${origin}/tavily`,
  VITE_JINA_BASE_URL: `${origin}/jina`,
  VITE_MODELS_DEV_BASE_URL: `${origin}/models-dev`
});

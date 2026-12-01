/**
 * What each chat API sends for a failure, as their docs describe it ("#err:<kind>" in the last user message).
 * [status, body, headers]; 'network' drops the connection, 'stream' and the in-stream refusals are handled by each route
 */
const FAILURES = {
  venice: {
    auth: [401, { error: 'Authentication failed', code: 'AUTHENTICATION_FAILED' }],
    balance: [402, { error: 'Insufficient USD or Diem balance to complete request.', code: 'INSUFFICIENT_BALANCE' }],
    rate: [429, { error: 'Rate limit exceeded for requests per minute.', code: 'RATE_LIMIT_EXCEEDED' }, { 'retry-after': '20' }],
    daily: [429, { error: 'Daily request limit reached for this model.', code: 'RATE_LIMIT_EXCEEDED' }],
    model: [404, { error: 'Specified model not found', code: 'MODEL_NOT_FOUND' }],
    context: [400, { error: { type: 'invalid_request_error', param: 'messages', code: 'context_length_exceeded', message: "This model's maximum context length is 32768 tokens. However, you requested 40213 tokens." } }],
    policy: [422, { error: 'Your request violates the content policy.', code: 'CONTENT_POLICY_VIOLATION' }],
    overloaded: [503, { error: 'The model is at capacity. Please try again later.', code: 'MODEL_AT_CAPACITY' }],
    server: [500, { error: 'Inference processing failed.', code: 'INFERENCE_FAILED' }],
    timeout: [504, { error: 'The request timed out. Use stream: true for long requests.', code: 'REQUEST_TIMEOUT' }]
  },
  anthropic: {
    auth: [401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }],
    balance: [400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } }],
    rate: [429, { type: 'error', error: { type: 'rate_limit_error', message: 'This request would exceed the rate limit for your organization of 50 requests per minute.' } }, { 'retry-after': '20' }],
    model: [404, { type: 'error', error: { type: 'not_found_error', message: 'model: claude-mock-9' } }],
    context: [400, { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 210432 tokens > 200000 maximum' } }],
    overloaded: [529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }],
    server: [500, { type: 'error', error: { type: 'api_error', message: 'Internal server error' } }],
    timeout: [504, { type: 'error', error: { type: 'timeout_error', message: 'Request timed out' } }]
  },
  gemini: {
    auth: [400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }] } }],
    balance: [402, { error: { code: 402, message: 'Your prepayment credits are depleted.', status: 'PAYMENT_REQUIRED' } }],
    rate: [429, { error: { code: 429, message: 'You exceeded your current quota, please check your plan and billing details.', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '17s' }] } }],
    daily: [429, { error: { code: 429, message: 'You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_requests_per_model_per_day, limit: 50', status: 'RESOURCE_EXHAUSTED' } }],
    model: [404, { error: { code: 404, message: 'models/gemini-mock-9 is not found for API version v1beta, or is not supported for generateContent.', status: 'NOT_FOUND' } }],
    context: [400, { error: { code: 400, message: 'The input token count (1210000) exceeds the maximum number of tokens allowed (1048576).', status: 'INVALID_ARGUMENT' } }],
    overloaded: [503, { error: { code: 503, message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE' } }],
    server: [500, { error: { code: 500, message: 'An internal error has occurred.', status: 'INTERNAL' } }],
    timeout: [504, { error: { code: 504, message: 'Deadline expired before operation could complete.', status: 'DEADLINE_EXCEEDED' } }]
  },
  openai: {
    auth: [401, { error: { message: 'Incorrect API key provided: sk-proj-mock1234567890abcdefWXYZ. You can find your API key at https://platform.openai.com/account/api-keys.', type: 'invalid_request_error', code: 'invalid_api_key' } }],
    balance: [429, { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' } }],
    rate: [429, { error: { message: 'Rate limit reached for requests per min. Please try again in 20s.', type: 'requests', code: 'rate_limit_exceeded' } }, { 'retry-after': '20' }],
    model: [404, { error: { message: 'The model `gpt-mock-9` does not exist or you do not have access to it.', type: 'invalid_request_error', code: 'model_not_found' } }],
    context: [400, { error: { message: "This model's maximum context length is 128000 tokens. However, your messages resulted in 130211 tokens.", type: 'invalid_request_error', param: 'messages', code: 'context_length_exceeded' } }],
    policy: [400, { error: { message: 'Your request was rejected as a result of our safety system.', type: 'invalid_request_error', code: 'content_policy_violation' } }],
    overloaded: [503, { error: { message: 'The server is overloaded or not ready yet.', type: 'server_error', code: 'server_is_overloaded' } }],
    server: [500, { error: { message: 'The server had an error while processing your request. Sorry about that!', type: 'server_error' } }],
    timeout: [504, { error: { message: 'Gateway timeout', type: 'server_error' } }]
  }
};

/**
 * The failure asked for in a request ("#err:<kind>" in its last user message). "context" ends once the conversation is
 * compacted (the request carries its summary), as a real conversation that was too long fits again
 */
export function failureAsked(lastUserMessage, request) {
  const kind = /#err:([a-z]+)/.exec(JSON.stringify(lastUserMessage ?? ''))?.[1];
  return kind === 'context' && JSON.stringify(request).includes('Summary of the conversation so far') ? undefined : kind;
}

/** Answer with the failure of this API, when there is one for the kind; true when answered */
export function fail(res, req, api, kind) {
  if (kind === 'network') {
    req.socket.destroy();
    return true;
  }
  const f = FAILURES[api][kind];
  if (!f) return false;
  const [status, body, headers = {}] = f;
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
  return true;
}

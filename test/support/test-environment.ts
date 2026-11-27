export const testEnvironment: Readonly<Record<string, string>> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  AUTH_MODE: 'disabled',
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'wagering',
  POSTGRES_PASSWORD: 'wagering',
  POSTGRES_DB: 'wagering_test',
  AWS_REGION: 'us-east-1',
  AWS_ENDPOINT_URL: 'http://localhost:4566',
  AWS_ACCESS_KEY_ID: 'test',
  AWS_SECRET_ACCESS_KEY: 'test',
  WAGER_TRANSACTIONS_QUEUE: 'wager-transactions.fifo',
  WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: 'wager-transactions-dlq.fifo',
  WAGERING_EVENTS_QUEUE: 'wagering-events.fifo',
};

export function applyTestEnvironment(): void {
  Object.assign(process.env, testEnvironment);
}

export class AuthenticationDisabledInProductionError extends Error {
  constructor() {
    super(
      'AUTH_MODE=disabled is not allowed when NODE_ENV=production; enable a real identity provider before starting in production',
    );
    this.name = 'AuthenticationDisabledInProductionError';
  }
}

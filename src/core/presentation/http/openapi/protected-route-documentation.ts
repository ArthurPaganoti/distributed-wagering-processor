import { applyDecorators } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiServiceUnavailableResponse,
} from '@nestjs/swagger';
import { correlationIdHeader } from '../correlation/correlation-id.middleware.js';
import { ErrorResponse } from '../errors/error.response.js';

export function ProtectedRouteDocumentation(): ClassDecorator {
  return applyDecorators(
    ApiBearerAuth(),
    ApiHeader({
      name: correlationIdHeader,
      required: false,
      description:
        'Liga os logs e os eventos deste pedido. Quando não vem, a API gera um e devolve no mesmo header',
    }),
    ApiServiceUnavailableResponse({
      description:
        'Falha passageira de infraestrutura (TEMPORARILY_UNAVAILABLE). Pode reenviar o mesmo pedido depois do tempo do header Retry-After',
      type: ErrorResponse,
    }),
  );
}

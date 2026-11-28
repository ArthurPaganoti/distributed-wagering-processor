import { ApiProperty } from '@nestjs/swagger';

export class InvalidFieldResponse {
  @ApiProperty({
    description: 'Caminho do campo inválido',
    example: 'money.amount',
  })
  readonly field!: string;

  @ApiProperty({
    description: 'O que está errado no campo',
    example: 'Invalid input: expected string, received number',
  })
  readonly message!: string;
}

export class ErrorResponse {
  @ApiProperty({
    description:
      'Código estável e legível por máquina. É ele que diz se vale reenviar',
    example: 'INVALID_REQUEST',
  })
  readonly code!: string;

  @ApiProperty({
    description: 'Explicação para quem lê, que pode mudar entre versões',
    example: 'The body of the request is invalid',
  })
  readonly message!: string;

  @ApiProperty({
    description: 'Os campos inválidos, quando o erro é de validação',
    type: [InvalidFieldResponse],
    required: false,
  })
  readonly details?: readonly InvalidFieldResponse[];
}

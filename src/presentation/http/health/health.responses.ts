import { ApiProperty } from '@nestjs/swagger';

export class LivenessResponse {
  @ApiProperty({ example: 'alive', enum: ['alive'] })
  readonly status!: 'alive';
}

export class DependencyStatusResponse {
  @ApiProperty({ example: 'postgres' })
  readonly dependency!: string;

  @ApiProperty({ example: 'up', enum: ['up', 'down'] })
  readonly status!: 'up' | 'down';

  @ApiProperty({
    required: false,
    example: 'Unreachable queues: wager-transactions.fifo',
  })
  readonly details?: string;
}

export class ReadinessResponse {
  @ApiProperty({ example: 'ready', enum: ['ready', 'not_ready'] })
  readonly status!: 'ready' | 'not_ready';

  @ApiProperty({ type: [DependencyStatusResponse] })
  readonly dependencies!: DependencyStatusResponse[];
}

import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../../../../shared/adapters/inbound/http/authentication/public.decorator.js';
import type { DependencyHealthReport } from '../../../application/ports/dependency-health-check.port.js';
import { CheckReadinessUseCase } from '../../../application/use-cases/check-readiness/check-readiness.use-case.js';
import {
  type DependencyStatusResponse,
  LivenessResponse,
  ReadinessResponse,
} from './dto/health.responses.js';

function toDependencyStatusResponse(
  report: DependencyHealthReport,
): DependencyStatusResponse {
  const { dependency, details } = report;
  const status = report.healthy ? 'up' : 'down';

  if (details !== undefined) {
    return { dependency, status, details };
  }

  return { dependency, status };
}

@ApiTags('health')
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly checkReadiness: CheckReadinessUseCase) {}

  @Get('live')
  @ApiOperation({
    summary: 'Informa se o processo está de pé',
    description:
      'Verificação de liveness. Responde sem consultar nenhuma dependência externa, então só falha quando o próprio processo travou ou caiu. Rota aberta, não exige credenciais.',
  })
  @ApiOkResponse({
    description: 'O processo está de pé',
    type: LivenessResponse,
  })
  live(): LivenessResponse {
    return { status: 'alive' };
  }

  @Get('ready')
  @ApiOperation({
    summary: 'Informa se o PostgreSQL e o SQS estão acessíveis',
    description:
      'Verificação de readiness. Faz uma consulta no PostgreSQL e procura cada fila no SQS, com limite de dois segundos para cada verificação. Rota aberta, não exige credenciais.',
  })
  @ApiOkResponse({
    description:
      'Todas as dependências estão acessíveis e a aplicação pode receber tráfego',
    type: ReadinessResponse,
    example: {
      status: 'ready',
      dependencies: [
        { dependency: 'postgres', status: 'up' },
        { dependency: 'sqs', status: 'up' },
      ],
    },
  })
  @ApiServiceUnavailableResponse({
    description:
      'Pelo menos uma dependência está inacessível; o corpo da resposta diz qual e por quê',
    type: ReadinessResponse,
    example: {
      status: 'not_ready',
      dependencies: [
        { dependency: 'postgres', status: 'up' },
        {
          dependency: 'sqs',
          status: 'down',
          details: 'Unreachable queues: wagering-events.fifo',
        },
      ],
    },
  })
  async ready(
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReadinessResponse> {
    const { ready, dependencies } = await this.checkReadiness.execute();

    response.status(ready ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);

    return {
      status: ready ? 'ready' : 'not_ready',
      dependencies: dependencies.map((report) =>
        toDependencyStatusResponse(report),
      ),
    };
  }
}

import { Controller, Get, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../../../../shared/adapters/inbound/http/authentication/public.decorator.js';
import { ReadMetricsUseCase } from '../../../application/use-cases/read-metrics/read-metrics.use-case.js';

@ApiTags('health')
@Public()
@Controller('metrics')
export class MetricsController {
  constructor(private readonly readMetrics: ReadMetricsUseCase) {}

  @Get()
  @ApiOperation({
    summary: 'Expõe as métricas da instância',
    description:
      'As métricas da instância no formato texto do Prometheus, para ser coletado. Cada instância expõe as suas. Rota aberta, como os health checks, não exige credenciais.',
  })
  @ApiOkResponse({
    description: 'As métricas no formato texto do Prometheus',
    content: { 'text/plain': { schema: { type: 'string' } } },
  })
  async metrics(
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    const document = await this.readMetrics.execute();

    response.setHeader('Content-Type', document.contentType);

    return document.body;
  }
}

export interface MetricsDocument {
  readonly contentType: string;
  readonly body: string;
}

export abstract class MetricsExpositionPort {
  abstract render(): Promise<MetricsDocument>;
}

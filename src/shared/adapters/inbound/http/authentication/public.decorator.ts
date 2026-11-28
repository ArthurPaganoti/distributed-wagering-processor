import { SetMetadata } from '@nestjs/common';

export const publicRouteMetadataKey = 'publicRoute';

export const Public = () => SetMetadata(publicRouteMetadataKey, true);

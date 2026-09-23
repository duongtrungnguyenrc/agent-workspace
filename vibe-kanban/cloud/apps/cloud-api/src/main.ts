import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import {
  getAppConfig,
  getProtocolConfig,
  getSwaggerConfig,
} from './config/utils/config-reader.util';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: false });
  const configService = app.get(ConfigService);
  const appConfig = getAppConfig(configService);
  const protocol = getProtocolConfig(configService);
  const swagger = getSwaggerConfig(configService);
  const logger = new Logger('bootstrap');

  // Fail closed. A control plane that starts without a signing key would enroll devices it can never send a
  // verifiable command to, and the failure would surface much later, as an unexplained refusal on a device.
  if (!protocol.signingPrivateKey || !protocol.signingPublicKey) {
    throw new Error(
      'COMMAND_SIGNING_PRIVATE_KEY and COMMAND_SIGNING_PUBLIC_KEY must both be configured',
    );
  }

  app.enableShutdownHooks();
  app.useGlobalPipes(
    new ValidationPipe({
      transform: appConfig.validation.transform,
      whitelist: appConfig.validation.whitelist,
      forbidNonWhitelisted: appConfig.validation.forbidNonWhitelisted,
    }),
  );

  if (appConfig.corsOrigins.length > 0) {
    app.enableCors({ origin: appConfig.corsOrigins, credentials: true });
  }

  const swaggerConfig = new DocumentBuilder()
    .setTitle(swagger.title)
    .setDescription(swagger.description)
    .setVersion(swagger.version)
    .addBearerAuth()
    .build();

  SwaggerModule.setup(swagger.path, app, SwaggerModule.createDocument(app, swaggerConfig));

  await app.listen(appConfig.port);
  logger.log(`${appConfig.name} listening on port ${appConfig.port}`);
}

void bootstrap();

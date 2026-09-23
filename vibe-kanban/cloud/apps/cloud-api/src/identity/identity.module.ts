import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { getAuthConfig } from '../config/utils/config-reader.util';
import { IdentityAuthController } from './controllers/identity-auth.controller';
import { IdentityRepository } from './repositories/identity.repository';
import { IdentityAuthService } from './services/identity-auth.service';

@Module({
  imports: [
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const auth = getAuthConfig(configService);

        return {
          secret: auth.jwtSecret,
          signOptions: { expiresIn: auth.accessTtlSeconds, algorithm: 'HS256' },
          verifyOptions: { algorithms: ['HS256'] },
        };
      },
    }),
  ],
  controllers: [IdentityAuthController],
  providers: [IdentityAuthService, IdentityRepository],
  exports: [IdentityRepository],
})
export class IdentityModule {}

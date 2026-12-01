import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { MfaService } from './mfa/mfa.service';
import { AuthEventsService } from './events/auth-events.service';
import { AuthEventsSweep } from './events/auth-events.sweep';
import { LoginBackoff } from './events/login-backoff';
import { SessionsController } from './events/sessions.controller';

@Global()
@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController, SessionsController],
  providers: [
    AuthService,
    MfaService,
    AuthEventsService,
    AuthEventsSweep,
    // M3: one in-process counter per application, like PerUserRateCounter.
    { provide: LoginBackoff, useFactory: () => new LoginBackoff() },
    // Order matters: authenticate first, then authorise by role.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AuthService, MfaService, AuthEventsService, AuthEventsSweep, LoginBackoff, JwtModule],
})
export class AuthModule {}

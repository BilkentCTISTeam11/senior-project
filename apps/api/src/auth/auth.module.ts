import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { MfaNoticesService } from './mfa/mfa-notices.service';
import { MfaService } from './mfa/mfa.service';
import { AuthEventsService } from './events/auth-events.service';
import { AuthEventsSweep } from './events/auth-events.sweep';
import { LoginBackoff } from './events/login-backoff';
import { SessionsController } from './events/sessions.controller';
import { StepUpController } from './step-up/step-up.controller';
import { StepUpGuard } from './step-up/step-up.guard';
import { StepUpService } from './step-up/step-up.service';
import { DeviceController } from './device/device.controller';
import { DeviceService } from './device/device.service';

@Global()
@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController, SessionsController, StepUpController, DeviceController],
  providers: [
    AuthService,
    MfaService,
    MfaNoticesService,
    AuthEventsService,
    AuthEventsSweep,
    // M3: one in-process counter per application, like PerUserRateCounter.
    { provide: LoginBackoff, useFactory: () => new LoginBackoff() },
    // M4: the route guard of @StepUp() (not global: it runs after the global guards).
    StepUpService,
    StepUpGuard,
    // M5: phone keys that sessions are bound to.
    DeviceService,
    // Order matters: authenticate first, then authorise by role.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AuthService, MfaService, MfaNoticesService, AuthEventsService, AuthEventsSweep, LoginBackoff, StepUpService, StepUpGuard, DeviceService, JwtModule],
})
export class AuthModule {}

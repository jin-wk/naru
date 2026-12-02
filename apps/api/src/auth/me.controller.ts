import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { type AuthUser, ClerkAuthGuard } from './clerk-auth.guard';

@Controller('v1')
export class MeController {
  @Get('me')
  @UseGuards(ClerkAuthGuard)
  me(@Req() req: Request & { auth?: AuthUser }) {
    return req.auth;
  }
}

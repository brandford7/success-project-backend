import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { UsersService } from './users.service';
import * as bcrypt from 'bcrypt';
import { RolesService } from '../role/role.service';

@Injectable()
export class AdminSeedService implements OnModuleInit {
  private readonly logger = new Logger(AdminSeedService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly rolesService: RolesService,
    private readonly config: AppConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.seedAdmin) {
      await this.seedAdmin();
    }
  }

  async seedAdmin(): Promise<void> {
    this.logger.log('Checking for admin user...');

    const adminEmail = this.config.adminEmail!.toLowerCase().trim();
    const adminPassword = this.config.adminPassword!;

    try {
      // Check if admin already exists
      const existingAdmin = await this.usersService.findByEmail(adminEmail);

      if (existingAdmin) {
        this.logger.log(`Admin user already exists: ${adminEmail}`);
        return;
      }

      // Ensure roles exist
      await this.rolesService.ensureDefaultRoles();

      // Get user and admin roles
      const userRole = await this.rolesService.findByName('user');
      const adminRole = await this.rolesService.findByName('admin');

      if (!userRole || !adminRole) {
        this.logger.error('❌ Required roles not found. Run roles seed first.');
        return;
      }

      // Hash password
      const hashedPassword = await bcrypt.hash(
        adminPassword,
        this.config.bcryptRounds,
      );

      // Create admin user
      // `create` deliberately refuses privileged roles; elevate explicitly.
      const created = await this.usersService.create({
        email: adminEmail,
        phoneNumber: null,
        password: hashedPassword,
        roleNames: ['user'],
      });
      await this.usersService.addRoleToUser(created.id, 'admin');

      this.logger.log('Admin user created successfully!');
      this.logger.log(`Admin email: ${adminEmail}`);
      this.logger.log(' Please change the password after first login!');
    } catch (error: unknown) {
      // ✅ Proper error handling
      if (error instanceof Error) {
        this.logger.error('Failed to seed admin user:', error.message);
        this.logger.error(error.stack);
      } else {
        this.logger.error('Failed to seed admin user:', String(error));
      }
    }
  }
}

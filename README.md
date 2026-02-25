# 🛡️ All Gov Alerts Backend | Secure Material Vault

The high-performance, secure backend architecture for the **All Government Alerts Platform**. Built with Node.js, Express, and Prisma, this system handles secure file streaming, real-time notifications, and premium payment processing.

## 🚀 Key Features

*   **🛡️ Multi-Level Security**:
    *   **Admin 2FA**: Mandatory email OTP verification for all administrator logins.
    *   **Single Session Locking**: Prevent multiple simultaneous logins from different devices.
    *   **Secure streaming**: PDF transmission using byte-range requests with dynamic watermark validation.
*   **🔔 Real-Time Echo System**:
    *   Instant notifications for material uploads, successful purchases, and security alerts.
*   **🧾 Premium Invoices**:
    *   Automated, professionally-styled HTML receipts sent directly to users' emails.
*   **🤝 Role-Based Control**:
    *   Granular access levels for Users and Administrators.

## 🛠️ Tech Stack

*   **Runtime**: Node.js
*   **Framework**: Express.js (TypeScript)
*   **ORM**: Prisma
*   **Database**: PostgreSQL
*   **Mailing**: Nodemailer (SMTP)
*   **Authentication**: JWT (Access + Refresh Tokens)

## 📋 Setup & Deployment

1.  **Environment Configuration**:
    Copy `.env.example` to `.env` and configure your credentials:
    ```env
    PORT=5000
    DATABASE_URL="postgresql://user:pass@localhost:5432/db"
    JWT_ACCESS_SECRET="your_secret"
    JWT_REFRESH_SECRET="your_secret"
    EMAIL_USER="you@gmail.com"
    EMAIL_PASS="your_app_password"
    ```

2.  **Installation**:
    ```bash
    npm install
    ```

3.  **Database Migration**:
    ```bash
    npx prisma generate
    npx prisma db push
    npx prisma db seed
    ```

4.  **Launch**:
    ```bash
    # Development
    npm run dev

    # Production
    npm run build
    npm start
    ```

## 🔐 API Documentation

*   **Auth**: `/api/auth` (Register, Login, 2FA, Logout, Me)
*   **Materials**: `/api/materials` (Upload, List, Stream, Details)
*   **Orders**: `/api/orders` (Buy, List, Admin List)
*   **Notifications**: `/api/notifications` (Refresh, Read, Clear)

---
© 2026 All Gov Alerts Platform. Developed for premium academic security.

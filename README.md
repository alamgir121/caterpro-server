# CaterPro Server

REST API for **CaterPro**, an online catering service management platform where customers book catering packages, managers run their catering business, and admins manage the whole platform. Customers pay the full amount only after the catering service is completed.

**Live URL:**  https://caterpro-client-chi.vercel.app

## Key Features

- JWT verification (BetterAuth JWKS) with role based access control for Admin, Catering Manager and Customer
- Package APIs with menu items, backend search, category and price filters, sorting and pagination
- Category management for admins
- Booking workflow: Pending, Confirmed, Preparation, In Progress, Completed
- Booking total is calculated on the server from the package price and guest count
- Pay after service: SSLCommerz payment is only allowed once a booking is Completed
- Server side payment verification, unique transaction IDs and duplicate payment protection
- Refund tracking, booking issue reporting and fraud handling
- MongoDB aggregation pipelines for dashboard statistics
- Reviews, wishlist and email notifications
- AI catering assistant powered by Gemini, answering only from real package data

## npm Packages Used

- express
- mongodb
- jose
- cors
- dotenv
- nodemailer

## Environment Variables

Copy `.env.example` to `.env` and fill in:

MONGODB_URI, DB_NAME, CLIENT_URL, SERVER_URL, SSL_STORE_ID, SSL_STORE_PASS, SSL_LIVE, GEMINI_API_KEY, GEMINI_MODEL, SMTP_USER, SMTP_PASS

## Run Locally

    npm install
    npm start


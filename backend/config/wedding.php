<?php

return [
    'access_code' => env('WEDDING_ACCESS_CODE'), // Guest access code from .env
    'require_code' => filter_var(env('WEDDING_REQUIRE_CODE', true), FILTER_VALIDATE_BOOLEAN), // false means no code is needed
];

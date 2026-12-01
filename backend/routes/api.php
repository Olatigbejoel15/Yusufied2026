<?php

use App\Http\Controllers\AdminController;
use App\Http\Controllers\MessageController;
use App\Http\Controllers\UploadController;
use Illuminate\Support\Facades\Route;

// Tells the website whether guests need a code
Route::get('/settings', fn () => response()->json(['requires_code' => (bool) config('wedding.require_code')]));

// Anyone can view
Route::get('/uploads', [UploadController::class, 'index']); // Gallery list
Route::get('/messages', [MessageController::class, 'index']); // Message wall list

// Adding anything passes through the code check (which lets everyone in when the code is switched off)
Route::middleware('access.code')->group(function () {
    Route::get('/access/check', fn () => response()->json(['ok' => true])); // Lets the website test a code
    Route::post('/uploads', [UploadController::class, 'store'])->middleware('throttle:120,1'); // Upload through Laravel (local use)
    Route::post('/uploads/prepare', [UploadController::class, 'prepare'])->middleware('throttle:600,1'); // Direct upload, step 1 (high limit: a venue shares one IP)
    Route::post('/uploads/complete', [UploadController::class, 'complete'])->middleware('throttle:600,1'); // Direct upload, step 3
    Route::post('/messages', [MessageController::class, 'store'])->middleware('throttle:60,1'); // Max 60 per minute per IP
});

// Admin login, limited to 10 tries a minute per IP
Route::post('/admin/login', [AdminController::class, 'login'])->middleware('throttle:10,1');

// Admin-only routes: they need a valid login token
Route::middleware('auth:sanctum')->prefix('admin')->group(function () {
    Route::get('/me', fn () => response()->json(['ok' => true])); // Lets the website check a saved token
    Route::post('/logout', [AdminController::class, 'logout']); // End the session
    Route::delete('/uploads/{upload}', [AdminController::class, 'destroyUpload']); // Delete a photo or video
    Route::delete('/messages/{message}', [AdminController::class, 'destroyMessage']); // Delete a message
});

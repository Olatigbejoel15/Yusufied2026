<?php

namespace App\Http\Controllers;

use App\Models\Upload;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

class UploadController extends Controller
{
    private const MAX_BYTES = 209715200; // 200 MB per file

    // Allowed extensions and the content type each one is saved with
    private const TYPES = [
        'jpg' => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'png' => 'image/png',
        'webp' => 'image/webp',
        'mp4' => 'video/mp4',
        'mov' => 'video/quicktime',
    ];

    // Name of the active disk ("public" locally, the bucket on Laravel Cloud)
    private function diskName(): string
    {
        return config('filesystems.default');
    }

    // GET /api/uploads: returns the gallery, newest first
    public function index(): JsonResponse
    {
        return response()->json(
            Upload::latest()->paginate(24) // 24 per batch fills 2, 3 and 4 column grids
        );
    }

    // POST /api/uploads: saves files sent through Laravel (used for local testing)
    public function store(Request $request): JsonResponse
    {
        $request->validate([
            'guest_name' => 'nullable|string|max:100', // Name is optional
            'files' => 'required|array|max:50', // At least one file, 50 at most
            'files.*' => 'file|mimes:jpg,jpeg,png,webp,mp4,mov|max:204800', // Each file max 200 MB (KB)
        ]);

        $saved = []; // Collects the records we create

        foreach ($request->file('files') as $file) {
            $path = $file->store('uploads', $this->diskName()); // Save on the active disk

            if (! $path) { // Storage refused the file
                return response()->json(['message' => 'Could not save the file.'], 500);
            }

            $saved[] = Upload::create([
                'guest_name' => $request->guest_name, // Same name for every file in this request
                'path' => $path, // Where the file was stored
                'type' => str_starts_with($file->getMimeType(), 'video') ? 'video' : 'image', // Detect type from MIME
                'original_name' => $file->getClientOriginalName(), // Name from the guest's phone
                'size' => $file->getSize(), // Size in bytes
            ]);
        }

        return response()->json($saved, 201); // 201 means "created"
    }

    // POST /api/uploads/prepare: step 1 of a direct upload, returns a signed link
    public function prepare(Request $request): JsonResponse
    {
        $data = $request->validate([
            'filename' => 'required|string|max:255', // Original file name
            'size' => 'required|integer|min:1|max:'.self::MAX_BYTES, // Bytes, 200 MB at most
        ]);

        $ext = strtolower(pathinfo($data['filename'], PATHINFO_EXTENSION)); // Extension from the name

        if (! isset(self::TYPES[$ext])) { // Only known photo and video types
            return response()->json(['message' => 'This file type is not allowed.'], 422);
        }

        $disk = $this->diskName(); // Active disk

        if (config("filesystems.disks.$disk.driver") !== 's3') { // A local folder cannot sign links
            return response()->json(['mode' => 'server']); // The website then uploads through Laravel
        }

        $key = 'uploads/'.Str::uuid().'.'.$ext; // Random name inside uploads/
        $type = self::TYPES[$ext]; // Content type we sign

        $signed = Storage::disk($disk)->temporaryUploadUrl(
            $key, // Where the file will be stored
            now()->addMinutes(60), // Link works for 60 minutes (slow phone networks)
            ['ContentType' => $type] // The upload must use exactly this content type
        );

        return response()->json([
            'mode' => 'direct', // The phone sends the file straight to the bucket
            'key' => $key, // Sent back in step 3
            'url' => $signed['url'], // Signed upload address
            'content_type' => $type, // Header the phone must send
        ]);
    }

    // POST /api/uploads/complete: step 3, records a file that reached the bucket
    public function complete(Request $request): JsonResponse
    {
        $data = $request->validate([
            'key' => ['required', 'string', 'regex:/^uploads\/[0-9a-f-]{36}\.(jpg|jpeg|png|webp|mp4|mov)$/'], // Only keys we made
            'guest_name' => 'nullable|string|max:100', // Optional name
            'original_name' => 'required|string|max:255', // Name from the phone
        ]);

        $disk = Storage::disk($this->diskName()); // Active disk

        if (! $disk->exists($data['key'])) { // The file never arrived
            return response()->json(['message' => 'File not found.'], 422);
        }

        $size = $disk->size($data['key']); // Real size from storage

        if ($size > self::MAX_BYTES) { // Someone sent more than we allow
            $disk->delete($data['key']); // Remove it
            return response()->json(['message' => 'File is too large.'], 422);
        }

        $ext = pathinfo($data['key'], PATHINFO_EXTENSION); // Extension from the key

        $upload = Upload::firstOrCreate( // Safe if the phone retries this call
            ['path' => $data['key']], // Same key means same upload
            [
                'guest_name' => $data['guest_name'] ?? null,
                'type' => str_starts_with(self::TYPES[$ext], 'video') ? 'video' : 'image',
                'original_name' => $data['original_name'],
                'size' => $size,
            ]
        );

        return response()->json($upload, 201);
    }
}

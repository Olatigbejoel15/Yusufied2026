<?php

namespace App\Http\Controllers;

use App\Models\Upload;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

class UploadController extends Controller
{
    // private const MAX_BYTES = 209715200; // 200 MB per file

    private const MAX_BYTES = 524288000; // 500 MB per file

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
            'files.*' => 'file|mimes:jpg,jpeg,png,webp,mp4,mov|max:512000', // Each file max 500 MB (KB)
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

    // POST /api/uploads/prepare: step 1 of a direct upload, returns signed links
    public function prepare(Request $request): JsonResponse
    {
        $data = $request->validate([
            'filename' => 'required|string|max:255', // Original file name
            'size' => 'required|integer|min:1|max:'.self::MAX_BYTES, // Bytes, 500 MB at most
        ], [
            'size.max' => 'This file is too large. The limit is 500 MB, so please choose a shorter video.', // Message the guest sees
        ]);

        $ext = strtolower(pathinfo($data['filename'], PATHINFO_EXTENSION)); // Extension from the name

        if (! isset(self::TYPES[$ext])) { // Only known photo and video types
            return response()->json(['message' => 'This file type is not allowed.'], 422);
        }

        $disk = $this->diskName(); // Active disk

        if (config("filesystems.disks.$disk.driver") !== 's3') { // A local folder cannot sign links
            return response()->json(['mode' => 'server']); // The website then uploads through Laravel
        }

        $id = (string) Str::uuid(); // One id shared by the file and its preview
        $key = 'uploads/'.$id.'.'.$ext; // Where the file will be stored
        $thumbKey = 'thumbs/'.$id.'.jpg'; // Where the preview will be stored
        $expires = now()->addMinutes(60); // Links work for 60 minutes (slow phone networks)

        $file = Storage::disk($disk)->temporaryUploadUrl($key, $expires, ['ContentType' => self::TYPES[$ext]]); // Signed link for the file
        $thumb = Storage::disk($disk)->temporaryUploadUrl($thumbKey, $expires, ['ContentType' => 'image/jpeg']); // Signed link for the preview

        return response()->json([
            'mode' => 'direct', // The phone sends the files straight to the bucket
            'key' => $key, // Sent back in step 3
            'url' => $file['url'], // Signed address for the file
            'content_type' => self::TYPES[$ext], // Header the phone must send
            'thumb_key' => $thumbKey, // Sent back in step 3
            'thumb_url' => $thumb['url'], // Signed address for the preview
        ]);
    }

    // POST /api/uploads/complete: step 3, records a file that reached the bucket
public function complete(Request $request): JsonResponse
{
    $data = $request->validate([
        'key' => ['required', 'string', 'regex:/^uploads\/[0-9a-f-]{36}\.(jpg|jpeg|png|webp|mp4|mov)$/'], // Only keys we made
        'thumb_key' => ['nullable', 'string', 'regex:/^thumbs\/[0-9a-f-]{36}\.jpg$/'], // Optional preview key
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

    $thumbPath = null; // Stays empty if there is no usable preview
    $thumbKey = $data['thumb_key'] ?? null; // Preview key from the phone

    if ($thumbKey
        && pathinfo($thumbKey, PATHINFO_FILENAME) === pathinfo($data['key'], PATHINFO_FILENAME) // Same id as the file
        && $disk->exists($thumbKey)) { // And it arrived
        if ($disk->size($thumbKey) <= 2097152) { // 2 MB or smaller
            $thumbPath = $thumbKey; // Keep it
        } else {
            $disk->delete($thumbKey); // Too big to be a preview
        }
    }

    $ext = pathinfo($data['key'], PATHINFO_EXTENSION); // Extension from the key

    $upload = Upload::firstOrCreate( // Safe if the phone retries this call
        ['path' => $data['key']], // Same key means same upload
        [
            'guest_name' => $data['guest_name'] ?? null,
            'thumb_path' => $thumbPath,
            'type' => str_starts_with(self::TYPES[$ext], 'video') ? 'video' : 'image',
            'original_name' => $data['original_name'],
            'size' => $size,
        ]
    );

    return response()->json($upload, 201);
}
}

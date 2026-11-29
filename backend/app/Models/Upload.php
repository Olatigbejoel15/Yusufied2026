<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Storage;

class Upload extends Model
{
    // Fields allowed to be saved in one go
    protected $fillable = ['guest_name', 'path', 'thumb_path', 'type', 'original_name', 'size']; // Fields allowed to be saved in one go

    // Adds "url" and "thumb_url" to every JSON response
    protected $appends = ['url', 'thumb_url']; // Added to every JSON response



    // Builds the public file address on whichever disk is active (local folder or bucket)
    public function getUrlAttribute(): string
    {
        return Storage::disk(config('filesystems.default'))->url($this->path);
    }

    // Public address of the small preview (empty for older uploads)
    public function getThumbUrlAttribute(): ?string
    {
        return $this->thumb_path
            ? Storage::disk(config('filesystems.default'))->url($this->thumb_path)
            : null;
    }
}

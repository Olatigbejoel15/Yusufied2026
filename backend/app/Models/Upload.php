<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Storage;

class Upload extends Model
{
    // Fields allowed to be saved in one go
    protected $fillable = ['guest_name', 'path', 'type', 'original_name', 'size'];

    // Adds "url" to every JSON response
    protected $appends = ['url'];

    // Builds the public file address on whichever disk is active (local folder or bucket)
    public function getUrlAttribute(): string
    {
        return Storage::disk(config('filesystems.default'))->url($this->path);
    }
}
